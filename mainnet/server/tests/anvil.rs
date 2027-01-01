//! The whole path with the real contract on a private anvil chain: sign, match, fill in parts, cancel, a transaction without
//! an answer, a result and the payout. It uses anvil's public test keys and nothing leaves this computer.
//!
//!   FOUNDRY_PROFILE=arc forge build && EXCHANGE_OUT=<absolute path of out/> cargo test -p probex-server --test anvil -- --ignored

use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use alloy::primitives::{Address, U256, keccak256};
use alloy::sol_types::SolCall;
use alloy::transports::http::reqwest::Client;
use net::{ADMIN, ARBITER, Calls, ChainOrder, Net, OPERATOR, PROPOSER, USER, sign, who};
use probex_core::{LAUNCH_FEE_BPS, LOT, Market, Order, Terms, cancel_digest, domain, market_id, order_digest, order_hash};
use probex_server::analytics::{AnalyticsView, SettlementView};
use probex_server::chain::{Chain, MarketStatus, Outcome};
use probex_server::history::{Event, What, market_sums, wallet_sums};
use probex_server::service::WorkError;
use probex_server::{
    CancelAnswer, Closed, ConfigError, EvmChain, Job, MemoryStore, Placed, Reject, Service, Settings, Step, Store,
};
use serde_json::{Value, json};

#[path = "common/net.rs"]
mod net;
#[path = "common/wire.rs"]
mod wire;

/// Two tests share the port of this session's private chain. One at a time has it.
static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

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

    // A start after the first matches would leave them out, so it is refused.
    let mut late = net.config(exchange, OPERATOR);
    late.first_block += 1;
    assert_eq!(EvmChain::start(late).await.err(), Some(ConfigError::OtherFirstBlock));

    let chain = EvmChain::start(net.config(exchange, OPERATOR)).await.expect("starts");
    let start = chain.now().await.expect("answers");
    let mut settings = Settings::new(CHAIN, exchange, net.first_block.load(Ordering::Relaxed));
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
    s.read_history().await.expect("reads");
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
    assert_eq!(record(&d).await.closed, None);
    s.read_history().await.expect("reads");
    assert_eq!(record(&d).await.closed, Some(Closed::Cancelled), "seen in the events, before any match");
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

    // Cem buys the other side and ends two pairs. Then Ben cancels everything at once on Arc.
    let i = order(cem, true, false, 60, 200);
    let j = order(ann, false, false, 60, 200);
    assert_eq!(put(ann, &j).await, Err(Reject::NotEnoughTokens));
    // Ann's sale of YES at 40 still waits: the two sales end one pair, and Cem gets the rest.
    let j = order(ben, false, false, 60, 300);
    assert_eq!((put(ben, &j).await, put(cem, &i).await), (ok(&j), ok(&i)));
    s.work().await.expect("works");
    assert_eq!((record(&i).await.closed, record(&j).await.closed), (Some(Closed::Filled), Some(Closed::Filled)));
    net.send(cem, Some(exchange), Calls::mergeCall { marketId: id, amount: 2_000_000 }.abi_encode()).await;
    let k = order(ben, true, true, 20, 600);
    assert_eq!(put(ben, &k).await, ok(&k));
    net.send(ben, Some(exchange), Calls::cancelAllOrdersCall {}.abi_encode()).await;
    s.read_history().await.expect("reads");
    assert_eq!(record(&k).await.closed, Some(Closed::Cancelled));

    let l = order(ann, true, true, 10, 1_000);
    assert_eq!(put(ann, &l).await, ok(&l));

    // The result and the payout. USDC refuses Ann's address, so the contract keeps what she won.
    net.at(market.closeTime).await;
    net.send(PROPOSER, Some(exchange), Calls::proposeCall { marketId: id, outcome: 1 }.abi_encode()).await;
    assert_eq!(s.work().await, Ok(vec![Step::Nothing]), "nothing is paid before the result is final");
    assert_eq!((record(&f).await.closed, record(&l).await.closed), (Some(Closed::Filled), Some(Closed::Expired)));
    net.at(market.closeTime + market.disputeWindow + 60).await;
    net.send(PROPOSER, Some(exchange), Calls::finalizeCall { marketId: id }.abi_encode()).await;
    assert_eq!(s.chain.market(id).await.expect("answers").status, MarketStatus::Final(Outcome::Yes));
    let won = s.chain.tokens(id, who(ann)).await.expect("answers").yes;
    let before = money(ann).await;
    net.send(ADMIN, Some(usdc), Calls::setBlockedCall { who: who(ann), value: true }.abi_encode()).await;
    assert!(matches!(s.work().await.expect("works")[..], [Step::Done(Job::PayOut { .. }), Step::Nothing]));
    assert_eq!((money(ann).await, s.chain.unpaid(who(ann)).await), (before, Ok(won)));
    net.send(ADMIN, Some(usdc), Calls::setBlockedCall { who: who(ann), value: false }.abi_encode()).await;
    net.send(cem, Some(exchange), Calls::sendUnpaidCall { wallet: who(ann) }.abi_encode()).await;
    assert_eq!(money(ann).await, before + U256::from(won));

    // A server that starts now with nothing but the chain reads the same history, to the unit, for every wallet.
    let fresh = Service::new(
        MemoryStore::default(),
        EvmChain::start(net.config(exchange, OPERATOR)).await.expect("starts"),
        Settings::new(CHAIN, exchange, net.first_block.load(Ordering::Relaxed)),
        3,
    );
    s.read_history().await.expect("reads");
    fresh.read_history().await.expect("reads");
    let events = fresh.store.market_events(id).await.expect("answers");
    assert_eq!(events, s.store.market_events(id).await.expect("answers"));
    assert!(events.iter().all(|e| e.at >= start));
    assert_eq!(market_sums(&events).expect("adds up").locked, 0);
    for user in [ann, ben, cem] {
        let mine = fresh.store.wallet_events(who(user)).await.expect("answers");
        let sums = wallet_sums(&mine, who(user)).expect("adds up");
        let spent: u128 = [sums.yes, sums.no].iter().map(|x| x.paid + x.fees).sum();
        let got: u128 = [sums.yes, sums.no].iter().map(|x| x.got).sum();
        assert_eq!(money(user).await, U256::from(1_000_000_000 - spent + got + sums.merged + sums.paid_out));
        assert_eq!(sums.merged, if user == cem { 2_000_000 } else { 0 });
        let kept = |e: &&Event| matches!(e.what, What::Held { .. } | What::Sent { .. });
        assert_eq!(mine.iter().filter(kept).count(), if user == ann { 2 } else { 0 });
    }
    assert_eq!(s.chain.market(id).await.expect("answers").locked, 0);
    assert!(s.store.markets().await.expect("answers").is_empty(), "finished");
    // Only the fees are left in the contract.
    assert_eq!(money_of(&net, usdc, exchange).await, net.call(exchange, Calls::owedCall {}).await);
}

/// Two disputed results with the real contract: one ruling changes the result, one does not and the bond is lost.
#[tokio::test]
#[ignore = "needs anvil and the compiled contract"]
async fn the_analytics_agree_with_the_real_contract() {
    const CHAIN: u64 = 31_337;
    let net = Net::start(8_553, CHAIN).await;
    let (usdc, exchange) = net.deploy().await;
    let server = async |me: u32| {
        let chain = EvmChain::start(net.config(exchange, OPERATOR)).await.expect("starts");
        Service::new(MemoryStore::default(), chain, Settings::new(CHAIN, exchange, net.first_block.load(Ordering::Relaxed)), me)
    };
    let s = server(1).await;
    let start = s.chain.now().await.expect("answers");
    let domain = domain(CHAIN, exchange);
    let words = |n: u8| Terms {
        category: "economics".into(),
        question: format!("Question {n}?"),
        rule: "YES or NO.".into(),
        if_unclear: "It is cancelled.".into(),
        source_name: "The office".into(),
        source_url: "https://office.example".into(),
    };
    let mut ids = Vec::new();
    for n in 0..2 {
        let market = Market {
            termsHash: words(n).hash(),
            tradingEnds: start + 86_400,
            closeTime: start + 86_400,
            cancelTime: start + 7 * 86_400,
            disputeWindow: 86_400,
            bond: 50_000_000,
            feeBps: LAUNCH_FEE_BPS,
        };
        let id = market_id(&market);
        s.store.add_market(id, market, Some(words(n))).await.expect("stored");
        ids.push(id);
        for (salt, (user, yes)) in [(USER, true), (USER + 1, false)].into_iter().enumerate() {
            let o = Order {
                wallet: who(user),
                marketId: id,
                buy: true,
                yes,
                priceCents: 50,
                amount: 400 * LOT,
                maxFeeBps: LAUNCH_FEE_BPS,
                expiry: start + 80_000,
                epoch: 0,
                salt: U256::from(salt),
            };
            s.place(o.clone(), sign(user, order_digest(&o, &domain))).await.expect("accepted");
            s.work().await.expect("works");
        }
    }
    let numbers = async |s: &Service<MemoryStore, EvmChain>| {
        s.read_history().await.expect("reads");
        let markets = s.markets_view().await.expect("answers");
        let a = s.analytics_view(&markets).await.expect("answers");
        let money = a.money.as_ref().expect("read");
        assert_eq!(money.owed, net.call(exchange, Calls::owedCall {}).await.to_string(), "the parts are the contract's owed()");
        assert_eq!(money.held, money_of(&net, usdc, exchange).await.to_string());
        a
    };
    let a = numbers(&s).await;
    let t = a.trading.expect("known");
    assert_eq!((t.volume.as_str(), t.matches, t.wallets, t.fees.as_str()), ("8000000", 2, 2, "40000"));

    net.at(start + 86_400).await;
    let cem = USER + 2;
    for id in &ids {
        net.send(PROPOSER, Some(exchange), Calls::proposeCall { marketId: *id, outcome: 1 }.abi_encode()).await;
        net.send(cem, Some(exchange), Calls::disputeCall { marketId: *id }.abi_encode()).await;
    }
    let a = numbers(&s).await;
    assert_eq!((a.money.expect("read").bonds.as_str(), a.trading.is_some()), ("100000000", true));
    assert!(a.settlements.expect("known").iter().all(|x| x.disputed.is_some() && x.result.is_none()));
    // The contract takes a ruling only after the time to dispute, which is a day here.
    net.at(start + 2 * 86_400 + 60).await;
    // The first ruling says NO, so the bond comes back. The second one says YES as proposed, and the bond is lost.
    for (id, outcome) in ids.iter().zip([2, 1]) {
        net.send(ARBITER, Some(exchange), Calls::ruleCall { marketId: *id, outcome }.abi_encode()).await;
    }
    s.work().await.expect("pays");
    let a = numbers(&s).await;
    assert_eq!(a.trading.as_ref().expect("known").fees, "40000");
    assert_eq!(a.money.as_ref().expect("read").fees, "50040000");
    let of = |id| a.settlements.as_ref().expect("known").iter().find(|x| x.market == id).expect("there");
    let short = |x: &SettlementView| (x.proposed.as_ref().map(|p| p.outcome), x.result.as_ref().map(|r| r.outcome));
    assert_eq!((short(of(ids[0])), short(of(ids[1]))), ((Some("yes"), Some("no")), (Some("yes"), Some("yes"))));

    // The fees leave, and a server that starts now says the same.
    net.send(ADMIN, Some(exchange), Calls::sendFeesCall {}.abi_encode()).await;
    let fresh = server(2).await;
    for (n, id) in (0..2).zip(&ids) {
        let market = s.store.market(*id).await.expect("answers").expect("there");
        fresh.store.add_market(*id, market, Some(words(n))).await.expect("stored");
    }
    let (b, c) = (numbers(&fresh).await, numbers(&s).await);
    let text = |v: &AnalyticsView| serde_json::to_string(v).expect("JSON");
    assert_eq!(text(&b), text(&c));
    assert_eq!(b.money.expect("read").held, "0");
}

async fn money_of(net: &Net, usdc: Address, who: Address) -> U256 {
    net.call(usdc, Calls::balanceOfCall { who }).await
}

#[tokio::test]
#[ignore = "needs anvil"]
async fn on_the_chain_id_of_arc_mainnet_it_does_not_start_with_orders_in_memory_only() {
    let net = Net::start(8_552, 5_042).await;
    assert_eq!(
        EvmChain::start(net.config(Address::repeat_byte(9), OPERATOR)).await.err(),
        Some(ConfigError::MainnetNeeds("EXCHANGE_DATABASE_URL"))
    );
}

/// Between the server and the chain: a node that refuses the questions about events it gets too often, as Arc's does.
/// It says that there are 30,000 blocks, because anvil needs many minutes to make them.
async fn strict_node(chain: u16, refuse: std::ops::Range<u32>, http_error: bool) -> (String, Arc<Mutex<Vec<Value>>>) {
    use axum::http::StatusCode;
    let asked = Arc::new(Mutex::new(Vec::new()));
    let (list, http) = (Arc::clone(&asked), Client::new());
    let answer = async move |body: String| {
        let question: Value = serde_json::from_str(&body).expect("JSON");
        if question["method"] == "eth_blockNumber" {
            return (StatusCode::OK, json!({ "jsonrpc": "2.0", "id": question["id"], "result": "0x7530" }).to_string());
        }
        if question["method"] == "eth_getLogs" {
            // Arc takes ten kinds of events in one question and no more.
            if question["params"][0]["topics"][0].as_array().is_some_and(|kinds| kinds.len() > 10) {
                let error = json!({ "code": -32012, "message": "requested range too large" });
                return (StatusCode::OK, json!({ "jsonrpc": "2.0", "id": question["id"], "error": error }).to_string());
            }
            let mut list = list.lock().expect("lock");
            list.push(question["params"][0].clone());
            if refuse.contains(&u32::try_from(list.len()).expect("few")) {
                let error = json!({ "code": -32005, "message": "rate limit exceeded" });
                let body = json!({ "jsonrpc": "2.0", "id": question["id"], "error": error }).to_string();
                return (if http_error { StatusCode::TOO_MANY_REQUESTS } else { StatusCode::OK }, body);
            }
            // After the check at the start: nothing happened in blocks that do not exist, and anvil refuses to look.
            if list.len() > 1 {
                return (StatusCode::OK, json!({ "jsonrpc": "2.0", "id": question["id"], "result": [] }).to_string());
            }
        }
        let sent = http.post(format!("http://127.0.0.1:{chain}")).header("content-type", "application/json").body(body);
        (StatusCode::OK, sent.send().await.expect("answers").text().await.expect("text"))
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a free port");
    let url = format!("http://{}", listener.local_addr().expect("has one"));
    let app = axum::Router::new().fallback(answer);
    tokio::spawn(async move { axum::serve(listener, app).await });
    (url, asked)
}

#[tokio::test]
#[ignore = "needs anvil and the compiled contract"]
async fn a_node_with_a_limit_is_asked_again_for_the_same_blocks() {
    const CHAIN: u64 = 31_337;
    let _one = ONE.lock().await;
    let net = Net::start(8_546, CHAIN).await;
    let (_, exchange) = net.deploy().await;
    for http_error in [false, true] {
        // The first one is the check at the start. Then the third range is refused twice.
        let (url, asked) = strict_node(net.port, 4..6, http_error).await;
        let mut config = net.config(exchange, OPERATOR);
        let first = config.first_block;
        config.rpc_url = url;
        let mut settings = Settings::new(CHAIN, exchange, first);
        settings.between_ranges = Duration::from_millis(20);
        let s = Service::new(MemoryStore::default(), EvmChain::start(config).await.expect("starts"), settings, 1);
        s.read_history().await.expect("reads");
        assert!(s.store.history_next().await.expect("answers") == 30_001);
        let asked = asked.lock().expect("lock").clone();
        let asked: Vec<_> = asked.iter().map(|q| (q["fromBlock"].clone(), q["toBlock"].clone())).collect();
        assert_eq!(asked.len(), 1 + 3 + 2, "{asked:?}");
        assert!(asked[3] == asked[4] && asked[4] == asked[5], "{asked:?}");
    }
}

#[tokio::test]
#[ignore = "needs anvil and the compiled contract"]
async fn after_a_pause_arc_is_asked_over_a_new_connection() {
    let _one = ONE.lock().await;
    let net = Net::start(8_546, 31_337).await;
    let (_, exchange) = net.deploy().await;
    let wire = wire::Wire::new(net.port).await;
    let mut config = net.config(exchange, OPERATOR);
    config.rpc_url = format!("http://127.0.0.1:{}", wire.port);
    let chain = EvmChain::start(config).await.expect("starts");
    let before = wire.made();
    chain.now().await.expect("answers");
    assert_eq!(wire.made(), before, "the connection is kept open");
    wire.cut();
    chain.after_pause();
    let since = std::time::Instant::now();
    chain.now().await.expect("answers");
    assert!(since.elapsed() < Duration::from_secs(2) && wire.made() == before + 1);
}

/// Between the server and the chain: a node that refuses these questions, by their number, with Arc's "too often". It also counts
/// the questions.
async fn busy_node(chain: u16, refuse: impl Fn(usize) -> bool + Clone + Send + Sync + 'static) -> (String, Arc<Mutex<usize>>) {
    let asked = Arc::new(Mutex::new(0));
    let (count, http) = (Arc::clone(&asked), Client::new());
    let answer = async move |body: String| {
        let question: Value = serde_json::from_str(&body).expect("JSON");
        let number = {
            let mut count = count.lock().expect("lock");
            *count += 1;
            *count
        };
        if refuse(number) {
            let error = json!({ "code": -32005, "message": "rate limit exceeded" });
            return json!({ "jsonrpc": "2.0", "id": question["id"], "error": error }).to_string();
        }
        let sent = http.post(format!("http://127.0.0.1:{chain}")).header("content-type", "application/json").body(body);
        sent.send().await.expect("answers").text().await.expect("text")
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a free port");
    let url = format!("http://{}", listener.local_addr().expect("has one"));
    let app = axum::Router::new().fallback(answer);
    tokio::spawn(async move { axum::serve(listener, app).await });
    (url, asked)
}

#[tokio::test]
#[ignore = "needs anvil and the compiled contract"]
async fn many_markets_are_one_question_and_a_busy_node_is_asked_again() {
    let _one = ONE.lock().await;
    let net = Net::start(8_546, 31_337).await;
    let (_, exchange) = net.deploy().await;
    let ids: Vec<_> = (1..=150u8).map(alloy::primitives::B256::repeat_byte).collect();
    // A private chain has no Multicall3. Then it asks one by one, and the answer is the same.
    let plain = EvmChain::start(net.config(exchange, OPERATOR)).await.expect("starts");
    let (_, one_by_one) = plain.markets(&ids).await.expect("answers");
    // The code of the one on Arc mainnet.
    let code = include_str!("common/multicall3.hex").trim();
    net.raw("anvil_setCode", json!(["0xcA11bde05977b3631167028862bE2a173976CA11", code])).await;
    // Each question is refused twice before it is answered.
    let (url, asked) = busy_node(net.port, |number| number % 3 != 0).await;
    let mut config = net.config(exchange, OPERATOR);
    config.rpc_url = url;
    // First a node that refuses nothing.
    let (quiet, _) = busy_node(net.port, |_| false).await;
    let mut start = net.config(exchange, OPERATOR);
    start.rpc_url = quiet;
    let quick = EvmChain::start(start).await.expect("starts");
    let (now, together) = quick.markets(&ids).await.expect("answers");
    assert_eq!((together.len(), &together), (150, &one_by_one));
    assert_eq!(now, quick.now().await.expect("answers"));
    assert!(together.iter().all(|m| m.status == MarketStatus::New && !m.paused && m.locked == 0));
    // The pauser stops one market, and then everything.
    net.send(4, Some(exchange), Calls::setMarketPausedCall { marketId: ids[120], paused: true }.abi_encode()).await;
    let paused = |all: Vec<probex_server::chain::MarketNow>| all.iter().filter(|m| m.paused).count();
    assert_eq!(paused(quick.markets(&ids).await.expect("answers").1), 1);
    net.send(4, Some(exchange), Calls::setPausedCall { paused: true }.abi_encode()).await;
    assert_eq!(paused(quick.markets(&ids).await.expect("answers").1), 150);
    assert!(quick.markets(&[]).await.expect("answers").0 > 0);
    // The busy node: asked again until it answers. Two rounds for 150 markets, each refused twice.
    let busy = EvmChain::start(config).await.expect("starts at a busy node too");
    *asked.lock().expect("lock") = 0;
    assert_eq!(paused(busy.markets(&ids).await.expect("answers").1), 150);
    assert_eq!(*asked.lock().expect("lock"), 6);
}
