//! The whole path with the real contract on a private anvil chain: sign, match, fill in parts, cancel, a transaction without
//! an answer, a result and the payout. It uses anvil's public test keys and nothing leaves this computer.
//!
//!   forge build && EXCHANGE_OUT=<absolute path of out/> cargo test -p probex-server --test anvil -- --ignored

use std::process::{Child, Command, Stdio};
use std::time::Duration;

use alloy::primitives::{Address, B256, Bytes, U256, keccak256};
use alloy::providers::{Provider, ProviderBuilder, RootProvider};
use alloy::rpc::types::TransactionRequest;
use alloy::signers::SignerSync;
use alloy::signers::local::PrivateKeySigner;
use alloy::sol;
use alloy::sol_types::{SolCall, SolValue};
use probex_core::{LAUNCH_FEE_BPS, LOT, Market, Order, cancel_digest, domain, order_digest, order_hash};
use probex_server::chain::{Chain, MarketStatus, Outcome};
use probex_server::service::WorkError;
use probex_server::{
    CancelAnswer, Closed, Config, ConfigError, EvmChain, Job, MemoryStore, Placed, Reject, Service, Settings, Step, Store,
};
use serde_json::{Value, json};

sol! {
    struct Limits { uint128 order; uint128 market; uint128 total; }
    struct Setup {
        address usdc; address admin; address operator; address proposer; address arbiter; address pauser; address treasury;
        Limits limits; Limits hardLimits;
    }
    struct ChainOrder {
        address wallet; bytes32 marketId; bool buy; bool yes; uint8 priceCents; uint128 amount; uint16 maxFeeBps; uint64 expiry;
        uint64 epoch; uint256 salt;
    }
    interface Calls {
        function mint(address to, uint256 amount) external;
        function approve(address spender, uint256 value) external returns (bool);
        function setBlocked(address who, bool value) external;
        function balanceOf(address who) external view returns (uint256);
        function cancelOrder(ChainOrder order) external;
        function propose(bytes32 marketId, uint8 outcome) external;
        function finalize(bytes32 marketId) external;
        function owed() external view returns (uint256);
        function grantRole(bytes32 role, address account) external;
        function revokeRole(bytes32 role, address account) external;
    }
}

/// anvil's first test keys, known to everybody.
const KEYS: [&str; 9] = [
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
    "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
    "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
    "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
    "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
    "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e",
    "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356",
    "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97",
];
const ADMIN: usize = 0;
const OPERATOR: usize = 1;
const PROPOSER: usize = 2;
const ARBITER: usize = 3;
const PAUSER: usize = 4;
const TREASURY: usize = 5;
const USER: usize = 6;

struct Anvil(Child, u16);
impl Drop for Anvil {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Net {
    anvil: Anvil,
    rpc: RootProvider,
}

fn key(i: usize) -> PrivateKeySigner {
    KEYS[i].parse().expect("a test key")
}
fn who(i: usize) -> Address {
    key(i).address()
}
fn creation_code(file: &str, contract: &str) -> Vec<u8> {
    let out = std::env::var("EXCHANGE_OUT").expect("EXCHANGE_OUT is the out folder of forge build");
    let text = std::fs::read_to_string(format!("{out}/{file}/{contract}.json")).expect("run forge build first");
    let json: Value = serde_json::from_str(&text).expect("JSON");
    json["bytecode"]["object"].as_str().expect("code").parse::<Bytes>().expect("hex").to_vec()
}

impl Net {
    async fn start(port: u16, chain_id: u64) -> Self {
        let child = Command::new("anvil")
            .args(["--port", &port.to_string(), "--chain-id", &chain_id.to_string(), "--silent"])
            .stdout(Stdio::null())
            .spawn()
            .expect("anvil is installed with Foundry");
        let net = Self {
            anvil: Anvil(child, port),
            rpc: ProviderBuilder::default().connect_http(format!("http://127.0.0.1:{port}").parse().expect("a URL")),
        };
        for _ in 0..100 {
            if net.rpc.get_chain_id().await.is_ok_and(|id| id == chain_id) {
                return net;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("anvil did not start");
    }

    fn config(&self, exchange: Address, operator: usize) -> Config {
        Config { rpc_url: format!("http://127.0.0.1:{}", self.anvil.1), exchange, operator: key(operator) }
    }

    async fn raw(&self, method: &'static str, params: Value) -> Value {
        self.rpc.raw_request(method.into(), params).await.expect(method)
    }

    /// Sends from a wallet anvil knows. Returns the address of a new contract, if it made one.
    async fn send(&self, from: usize, to: Option<Address>, data: Vec<u8>) -> Address {
        let mut tx = json!({ "from": who(from), "data": Bytes::from(data), "gas": "0xe4e1c0" });
        if let Some(to) = to {
            tx["to"] = json!(to);
        }
        let hash = self.raw("eth_sendTransaction", json!([tx])).await;
        let mut receipt = Value::Null;
        for _ in 0..50 {
            receipt = self.raw("eth_getTransactionReceipt", json!([hash])).await;
            if !receipt.is_null() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(receipt["status"], "0x1", "{receipt}");
        serde_json::from_value(receipt["contractAddress"].clone()).unwrap_or_default()
    }

    async fn call<T: SolCall>(&self, to: Address, call: T) -> T::Return {
        let out = self.rpc.call(TransactionRequest::default().to(to).input(call.abi_encode().into())).await.expect("reads");
        T::abi_decode_returns(&out).expect("decodes")
    }

    async fn deploy(&self) -> (Address, Address) {
        let usdc = self.send(ADMIN, None, creation_code("ExchangeBase.t.sol", "TestUsdc")).await;
        let limits = Limits { order: 100_000_000, market: 1_000_000_000, total: 1_000_000_000 };
        let setup = Setup {
            usdc,
            admin: who(ADMIN),
            operator: who(OPERATOR),
            proposer: who(PROPOSER),
            arbiter: who(ARBITER),
            pauser: who(PAUSER),
            treasury: who(TREASURY),
            limits: limits.clone(),
            hardLimits: limits,
        };
        let mut code = creation_code("ProbexExchange.sol", "ProbexExchange");
        code.extend(setup.abi_encode());
        let exchange = self.send(ADMIN, None, code).await;
        for i in USER..USER + 3 {
            self.send(ADMIN, Some(usdc), Calls::mintCall { to: who(i), amount: U256::from(1_000_000_000u64) }.abi_encode()).await;
            let approve = Calls::approveCall { spender: exchange, value: U256::from(500_000_000u64) };
            self.send(i, Some(usdc), approve.abi_encode()).await;
        }
        (usdc, exchange)
    }

    async fn at(&self, time: u64) {
        self.raw("evm_setNextBlockTimestamp", json!([time])).await;
        self.raw("evm_mine", json!([])).await;
    }
}

fn sign(user: usize, digest: B256) -> Bytes {
    key(user).sign_hash_sync(&digest).expect("signs").as_bytes().to_vec().into()
}

#[tokio::test]
#[ignore = "needs anvil and the compiled contract"]
async fn the_whole_path_on_a_private_chain() {
    const CHAIN: u64 = 31_337;
    let net = Net::start(8_551, CHAIN).await;
    let (usdc, exchange) = net.deploy().await;

    // It refuses the wrong wallet and the wrong contract.
    assert_eq!(EvmChain::start(net.config(exchange, PROPOSER)).await.err(), Some(ConfigError::NotOperator));
    assert_eq!(EvmChain::start(net.config(usdc, OPERATOR)).await.err(), Some(ConfigError::OtherRules));
    assert_eq!(EvmChain::start(net.config(Address::repeat_byte(9), OPERATOR)).await.err(), Some(ConfigError::NoExchange));

    let chain = EvmChain::start(net.config(exchange, OPERATOR)).await.expect("starts");
    let start = chain.now().await.expect("answers");
    let mut settings = Settings::new(CHAIN, exchange);
    (settings.looks, settings.pause) = (10, Duration::from_millis(100));
    let s = Service::new(MemoryStore::default(), chain, settings, 1);
    let market = Market {
        termsHash: keccak256("the rehearsal"),
        tradingEnds: start + 86_400,
        closeTime: start + 90_000,
        cancelTime: start + 90_000 + 5 * 86_400,
        disputeWindow: 86_400,
        bond: 50_000_000,
        feeBps: LAUNCH_FEE_BPS,
    };
    let id = s.add_market(market.clone()).await.expect("stored");
    let domain = domain(CHAIN, exchange);
    let mut salt = 0u64;
    let mut order = |user: usize, buy: bool, yes: bool, cents: u8, hundredths: u128| {
        salt += 1;
        Order {
            wallet: who(user),
            marketId: id,
            buy,
            yes,
            priceCents: cents,
            amount: hundredths * LOT,
            maxFeeBps: LAUNCH_FEE_BPS,
            expiry: start + 80_000,
            epoch: 0,
            salt: U256::from(salt),
        }
    };
    let (ann, ben, cem) = (USER, USER + 1, USER + 2);
    let put = async |user: usize, o: &Order| s.place(o.clone(), sign(user, order_digest(o, &domain))).await;
    let ok = |o: &Order| Ok(Placed::Accepted(order_hash(o)));
    let record = async |o: &Order| s.store.order(order_hash(o)).await.expect("answers").expect("is there");
    let money = async |i: usize| net.call(usdc, Calls::balanceOfCall { who: who(i) }).await;

    // Two users sign, and the orders match in part.
    let a = order(ann, true, true, 55, 1_000);
    let b = order(ben, true, false, 60, 400);
    assert_eq!(put(ann, &a).await, ok(&a));
    assert_eq!(put(ben, &a).await, Ok(Placed::AlreadyThere(order_hash(&a))));
    let stolen = order(ann, true, true, 55, 1_000);
    assert_eq!(put(ben, &stolen).await, Err(Reject::Order(probex_core::Refusal::BadSignature)));
    assert_eq!(put(ben, &b).await, ok(&b));
    let job = Job::Match { market: id, taker: order_hash(&b), makers: vec![order_hash(&a)] };
    assert_eq!(s.work().await, Ok(vec![Step::Done(job), Step::Nothing]));
    assert_eq!((record(&a).await.filled, record(&a).await.closed), (4_000_000, None));
    assert_eq!(record(&b).await.closed, Some(Closed::Filled));
    assert_eq!(money(ann).await, U256::from(1_000_000_000u64 - 2_200_000));
    assert_eq!(money(ben).await, U256::from(1_000_000_000u64 - 1_800_000 - 18_000));

    // Nobody answers: the transaction waits, a copy with a higher fee goes out, and only one of them happens.
    net.raw("evm_setAutomine", json!([false])).await;
    let c = order(cem, true, false, 45, 300);
    assert_eq!(put(cem, &c).await, ok(&c));
    assert!(matches!(s.work().await.expect("works")[..], [Step::Waiting(_)]));
    let first = s.store.pending().await.expect("answers").expect("under way");
    // Cancelling now is too late, and the answer says so.
    let h = order_hash(&c);
    assert_eq!(s.cancel(h, &sign(cem, cancel_digest(h, &domain))).await, Ok(CancelAnswer::MatchUnderWay));
    let mut hasty = settings;
    hasty.replace_after = 0;
    let other = Service::new(s.store.clone(), EvmChain::start(net.config(exchange, OPERATOR)).await.expect("starts"), hasty, 2);
    assert!(matches!(other.work().await.expect("works")[..], [Step::Waiting(_)]));
    let second = s.store.pending().await.expect("answers").expect("under way");
    assert_eq!((second.nonce, second.sent.len()), (first.nonce, 2));
    net.raw("evm_setAutomine", json!([true])).await;
    net.raw("evm_mine", json!([])).await;
    assert!(matches!(s.work().await.expect("works")[..], [Step::Done(_), Step::Nothing]));
    assert_eq!((record(&a).await.filled, record(&c).await.filled), (7_000_000, 3_000_000));
    let mined = net.raw("eth_getTransactionReceipt", json!([second.sent[1].hash])).await;
    assert_eq!(mined["status"], "0x1", "the copy with the higher fee was the one that counted");
    assert!(net.raw("eth_getTransactionReceipt", json!([second.sent[0].hash])).await.is_null());

    // Cancels, with us and without us.
    let h = order_hash(&a);
    assert_eq!(s.cancel(h, &sign(ann, cancel_digest(h, &domain))).await, Ok(CancelAnswer::Cancelled));
    let d = order(ann, true, true, 50, 300);
    assert_eq!(put(ann, &d).await, ok(&d));
    let on_chain = ChainOrder {
        wallet: d.wallet,
        marketId: d.marketId,
        buy: d.buy,
        yes: d.yes,
        priceCents: d.priceCents,
        amount: d.amount,
        maxFeeBps: d.maxFeeBps,
        expiry: d.expiry,
        epoch: d.epoch,
        salt: d.salt,
    };
    net.send(ann, Some(exchange), Calls::cancelOrderCall { order: on_chain }.abi_encode()).await;
    let e = order(ben, true, false, 60, 300);
    assert_eq!(put(ben, &e).await, ok(&e));
    assert_eq!(s.work().await, Ok(vec![Step::Nothing]));
    assert_eq!((record(&a).await.closed, record(&d).await.closed), (Some(Closed::Cancelled), Some(Closed::Cancelled)));

    // A sale of tokens, and a wallet that USDC blocks.
    let f = order(ann, false, true, 40, 100);
    assert_eq!(put(ann, &f).await, ok(&f));
    assert_eq!(put(ann, &order(ann, false, true, 40, 601)).await, Err(Reject::NotEnoughTokens));
    let g = order(ann, true, true, 41, 300);
    assert_eq!(put(ann, &g).await, ok(&g));
    net.send(ADMIN, Some(usdc), Calls::setBlockedCall { who: who(ann), value: true }.abi_encode()).await;
    assert_eq!(s.work().await, Ok(vec![Step::Nothing]));
    assert_eq!(record(&g).await.closed, Some(Closed::Refused(probex_core::Refusal::NoUsdc)));
    net.send(ADMIN, Some(usdc), Calls::setBlockedCall { who: who(ann), value: false }.abi_encode()).await;
    let h = order(cem, true, true, 50, 200);
    assert_eq!(put(cem, &h).await, ok(&h));
    // USDC stops for everybody: a transfer from the exchange to itself is refused too. No order is to blame.
    net.send(ADMIN, Some(usdc), Calls::setBlockedCall { who: exchange, value: true }.abi_encode()).await;
    assert_eq!(s.work().await, Err(WorkError::UsdcStopped));
    assert_eq!((record(&h).await.closed, record(&e).await.closed), (None, None));
    net.send(ADMIN, Some(usdc), Calls::setBlockedCall { who: exchange, value: false }.abi_encode()).await;
    // The operator role is taken away for a moment. No order is to blame, and the server says what the contract answered.
    let (role, account) = (keccak256("OPERATOR_ROLE"), who(OPERATOR));
    net.send(ADMIN, Some(exchange), Calls::revokeRoleCall { role, account }.abi_encode()).await;
    let Err(WorkError::Refused(why)) = s.work().await else { panic!("it has no role") };
    assert_eq!(why[..4], keccak256("AccessControlUnauthorizedAccount(address,bytes32)")[..4]);
    assert_eq!((record(&h).await.closed, record(&e).await.closed), (None, None));
    net.send(ADMIN, Some(exchange), Calls::grantRoleCall { role, account }.abi_encode()).await;
    s.work().await.expect("works");
    // It met the cheaper of the two first: the sale at 40 cents, equal to the NO buy at 60 and later, so the older one wins.
    assert_eq!(record(&h).await.closed, Some(Closed::Filled));
    assert_eq!(record(&e).await.filled + record(&f).await.filled, 2_000_000);
    assert_eq!(record(&e).await.filled, 2_000_000, "the older of two equal prices");

    // The result and the payout.
    net.at(market.closeTime).await;
    net.send(PROPOSER, Some(exchange), Calls::proposeCall { marketId: id, outcome: 1 }.abi_encode()).await;
    assert_eq!(s.work().await, Ok(vec![Step::Nothing]), "nothing is paid before the result is final");
    assert_eq!(record(&f).await.closed, Some(Closed::Expired));
    net.at(market.closeTime + market.disputeWindow + 60).await;
    net.send(PROPOSER, Some(exchange), Calls::finalizeCall { marketId: id }.abi_encode()).await;
    assert_eq!(s.chain.market(id).await.expect("answers").status, MarketStatus::Final(Outcome::Yes));
    let before = (money(ann).await, money(cem).await, money(ben).await);
    assert!(matches!(s.work().await.expect("works")[..], [Step::Done(Job::PayOut { .. }), Step::Nothing]));
    assert_eq!(money(ann).await, before.0 + U256::from(7_000_000));
    assert_eq!(money(cem).await, before.1 + U256::from(2_000_000));
    assert_eq!(money(ben).await, before.2);
    assert_eq!(s.chain.market(id).await.expect("answers").locked, 0);
    assert!(s.store.markets().await.expect("answers").is_empty(), "finished");
    // Only the fees are left in the contract.
    assert_eq!(money_of(&net, usdc, exchange).await, net.call(exchange, Calls::owedCall {}).await);
}

async fn money_of(net: &Net, usdc: Address, who: Address) -> U256 {
    net.call(usdc, Calls::balanceOfCall { who }).await
}

#[tokio::test]
#[ignore = "needs anvil"]
async fn it_does_not_start_on_the_chain_id_of_arc_mainnet() {
    let net = Net::start(8_552, 5_042).await;
    assert_eq!(EvmChain::start(net.config(Address::repeat_byte(9), OPERATOR)).await.err(), Some(ConfigError::MainnetClosed));
}
