//! The whole path with the real contract on a private anvil chain: sign, match, fill in parts, cancel, a transaction without
//! an answer, a result and the payout. It uses anvil's public test keys and nothing leaves this computer.
//!
//!   FOUNDRY_PROFILE=arc forge build && EXCHANGE_OUT=<absolute path of out/> cargo test -p probex-server --test anvil -- --ignored

use std::time::Duration;

use alloy::primitives::{Address, U256, keccak256};
use alloy::sol_types::SolCall;
use net::{ADMIN, Calls, ChainOrder, Net, OPERATOR, PROPOSER, USER, sign, who};
use probex_core::{LAUNCH_FEE_BPS, LOT, Market, Order, cancel_digest, domain, order_digest, order_hash};
use probex_server::chain::{Chain, MarketStatus, Outcome};
use probex_server::service::WorkError;
use probex_server::{
    CancelAnswer, Closed, ConfigError, EvmChain, Job, MemoryStore, Placed, Reject, Service, Settings, Step, Store,
};
use serde_json::json;

#[path = "common/net.rs"]
mod net;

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
