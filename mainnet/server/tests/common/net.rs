//! A private anvil chain with the real contract, for the test (`anvil.rs`) and for the pages on this computer
//! (`examples/local.rs`). Only anvil's public test keys, and nothing leaves this computer.
#![allow(dead_code)]

use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use alloy::primitives::{Address, B256, Bytes, U256};
use alloy::providers::{Provider, ProviderBuilder, RootProvider};
use alloy::rpc::types::TransactionRequest;
use alloy::signers::SignerSync;
use alloy::signers::local::PrivateKeySigner;
use alloy::sol;
use alloy::sol_types::{SolCall, SolValue};
use probex_server::Config;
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
        function cancelAllOrders() external;
        function merge(bytes32 marketId, uint128 amount) external;
        function sendUnpaid(address wallet) external;
        function propose(bytes32 marketId, uint8 outcome) external;
        function finalize(bytes32 marketId) external;
        function owed() external view returns (uint256);
        function dispute(bytes32 marketId) external;
        function rule(bytes32 marketId, uint8 outcome) external;
        function sendFees() external;
        function setPaused(bool paused) external;
        function setMarketPaused(bytes32 marketId, bool paused) external;
        function grantRole(bytes32 role, address account) external;
        function revokeRole(bytes32 role, address account) external;
    }
}

/// anvil's first test keys, known to everybody.
pub const KEYS: [&str; 10] = [
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
    "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
    "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
    "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
    "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
    "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e",
    "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356",
    "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97",
    "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6",
];
pub const ADMIN: usize = 0;
pub const OPERATOR: usize = 1;
pub const PROPOSER: usize = 2;
pub const ARBITER: usize = 3;
pub const PAUSER: usize = 4;
pub const TREASURY: usize = 5;
pub const USER: usize = 6;

/// Ends with the program that started it.
pub struct Anvil(Child);
impl Drop for Anvil {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub struct Net {
    /// `None` when the chain ran before this program. Then it goes on after it.
    pub anvil: Option<Anvil>,
    pub port: u16,
    /// Where `deploy_exchange` put the exchange.
    pub first_block: AtomicU64,
    pub rpc: RootProvider,
}

pub fn key(i: usize) -> PrivateKeySigner {
    KEYS[i].parse().expect("a test key")
}
pub fn who(i: usize) -> Address {
    key(i).address()
}
pub fn creation_code(file: &str, contract: &str) -> Vec<u8> {
    let out = std::env::var("EXCHANGE_OUT").expect("EXCHANGE_OUT is the out folder of forge build");
    let text = std::fs::read_to_string(format!("{out}/{file}/{contract}.json")).expect("run forge build first");
    let json: Value = serde_json::from_str(&text).expect("JSON");
    json["bytecode"]["object"].as_str().expect("code").parse::<Bytes>().expect("hex").to_vec()
}

impl Net {
    fn at_port(port: u16) -> Self {
        let rpc = ProviderBuilder::default().connect_http(format!("http://127.0.0.1:{port}").parse().expect("a URL"));
        Self { anvil: None, port, first_block: AtomicU64::new(0), rpc }
    }

    /// A chain that runs already, if it is the private one.
    pub async fn running(port: u16, chain_id: u64) -> Option<Self> {
        let net = Self::at_port(port);
        let version = net.rpc.get_client_version().await.ok()?;
        let id = net.rpc.get_chain_id().await.ok()?;
        assert!(version.starts_with("anvil") && id == chain_id, "something else answers at port {port}");
        Some(net)
    }

    pub async fn start(port: u16, chain_id: u64) -> Self {
        let child = Command::new("anvil")
            .args(["--port", &port.to_string(), "--chain-id", &chain_id.to_string(), "--silent"])
            .stdout(Stdio::null())
            .spawn()
            .expect("anvil is installed with Foundry");
        let net = Self { anvil: Some(Anvil(child)), ..Self::at_port(port) };
        for _ in 0..100 {
            if net.rpc.get_chain_id().await.is_ok_and(|id| id == chain_id) {
                return net;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("anvil did not start");
    }

    pub fn config(&self, exchange: Address, operator: usize) -> Config {
        let first_block = self.first_block.load(Ordering::Relaxed);
        let rpc_url = format!("http://127.0.0.1:{}", self.port);
        let operator = key(operator);
        Config {
            rpc_url,
            exchange,
            first_block,
            operator,
            database: None,
            market_requests: false,
            wallets: None,
            site_secret: None,
            close_orders_before: None,
            listen: std::net::SocketAddr::from(([127, 0, 0, 1], 0)),
            hosted: false,
        }
    }

    pub async fn raw(&self, method: &'static str, params: Value) -> Value {
        self.rpc.raw_request(method.into(), params).await.expect(method)
    }

    /// Sends from a wallet anvil knows. Returns the address of a new contract, if it made one.
    pub async fn send(&self, from: usize, to: Option<Address>, data: Vec<u8>) -> Address {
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

    pub async fn call<T: SolCall>(&self, to: Address, call: T) -> T::Return {
        let out = self.rpc.call(TransactionRequest::default().to(to).input(call.abi_encode().into())).await.expect("reads");
        T::abi_decode_returns(&out).expect("decodes")
    }

    pub async fn deploy(&self) -> (Address, Address) {
        let usdc = self.send(ADMIN, None, creation_code("ExchangeBase.t.sol", "TestUsdc")).await;
        (usdc, self.deploy_exchange(usdc, USER..USER + 3).await)
    }

    /// The exchange for this USDC. Every user gets 1,000 USDC and allows the exchange to take 500.
    pub async fn deploy_exchange(&self, usdc: Address, users: std::ops::Range<usize>) -> Address {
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
        self.first_block.store(self.rpc.get_block_number().await.expect("a number"), Ordering::Relaxed);
        for i in users {
            self.send(ADMIN, Some(usdc), Calls::mintCall { to: who(i), amount: U256::from(1_000_000_000u64) }.abi_encode()).await;
            let approve = Calls::approveCall { spender: exchange, value: U256::from(500_000_000u64) };
            self.send(i, Some(usdc), approve.abi_encode()).await;
        }
        exchange
    }

    pub async fn at(&self, time: u64) {
        self.raw("evm_setNextBlockTimestamp", json!([time])).await;
        self.raw("evm_mine", json!([])).await;
    }
}

pub fn sign(user: usize, digest: B256) -> Bytes {
    key(user).sign_hash_sync(&digest).expect("signs").as_bytes().to_vec().into()
}
