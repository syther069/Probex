//! A server that stops, with the real contract on a private chain and a real Postgres. Everything stays on this computer.
//!
//!   EXCHANGE_OUT=<absolute path of out/> EXCHANGE_TEST_DATABASE=postgres://probex_test@127.0.0.1:55433/postgres \
//!     cargo test -p probex-server --test restart -- --ignored

use std::process::{Child, Command, Stdio};
use std::sync::atomic::Ordering;
use std::time::Duration;

use alloy::primitives::{Address, B256, Bytes, U256};
use alloy::sol_types::SolCall;
use alloy::transports::http::reqwest::Client;
use axum::http::header::{AUTHORIZATION, HeaderMap, HeaderValue};
use net::{Calls, KEYS, Net, OPERATOR, PAUSER, PROPOSER, USER, sign, who};
use probex_core::{Eip712Domain, LAUNCH_FEE_BPS, LOT, Market, Order, domain, order_digest, order_hash};
use probex_server::chain::{EventsError, Funds, LimitsNow, MarketNow, MoneyNow, OnChain, Tokens, Trial};
use probex_server::history::{Event, What};
use probex_server::store::Signed;
use probex_server::{Chain, ChainError, Closed, EvmChain, PgStore, Placed, Service, Settings, Store};
use serde_json::{Value, json};
use stores::{AnyStore, Life, Mortal, client, new_tables};

#[path = "common/net.rs"]
mod net;
#[path = "common/stores.rs"]
mod stores;

const CHAIN: u64 = 31_337;
/// The port of the private chain. One test at a time has it.
const PORT: u16 = 8_546;
static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct MortalChain(EvmChain, Life);

macro_rules! mortal_chain {
    ($($name:ident($($arg:ident: $kind:ty),*) -> $out:ty,)*) => {
        impl Chain for MortalChain {
            fn operator(&self) -> Address {
                self.0.operator()
            }
            $(async fn $name(&self, $($arg: $kind),*) -> Result<$out, ChainError> {
                self.1.step(self.0.$name($($arg),*)).await
            })*
            async fn events(&self, from: u64, to: u64) -> Result<Vec<Event>, EventsError> {
                self.1.step(self.0.events(from, to)).await
            }
        }
    };
}
mortal_chain! {
    now() -> u64,
    order(hash: B256, wallet: Address) -> OnChain,
    market(id: B256) -> MarketNow,
    limits() -> LimitsNow,
    tokens(market: B256, wallet: Address) -> Tokens,
    funds(wallet: Address) -> Funds,
    usdc_works() -> bool,
    can_pay(wallet: Address, usdc: u128) -> bool,
    smart_wallet_signed(wallet: Address, digest: B256, signature: &Bytes) -> bool,
    is_proposer(wallet: Address) -> bool,
    try_call(call: &Bytes) -> Trial,
    next_nonce() -> u64,
    sign(call: &Bytes, nonce: u64, above: Option<u128>) -> Signed,
    send(raw: &Bytes) -> (),
    unpaid(wallet: Address) -> u128,
    money() -> MoneyNow,
    head() -> u64,
}

/// The chain, the contract, the database and one market. Every server of it is a program of its own.
struct Place {
    net: Net,
    usdc: Address,
    exchange: Address,
    url: String,
    ends: u64,
    market: B256,
    domain: Eip712Domain,
    salt: u64,
}

impl Place {
    async fn new() -> Self {
        let net = Net::start(PORT, CHAIN).await;
        let (usdc, exchange) = net.deploy().await;
        let url = new_tables().await;
        let mut place = Self { net, usdc, exchange, url, ends: 0, market: B256::ZERO, domain: domain(CHAIN, exchange), salt: 0 };
        let s = place.server(1, Life::default()).await;
        place.ends = s.chain.now().await.expect("answers") + 86_400;
        let market = Market {
            termsHash: B256::repeat_byte(1),
            tradingEnds: place.ends,
            closeTime: place.ends,
            cancelTime: place.ends + 6 * 86_400,
            disputeWindow: 86_400,
            bond: 50_000_000,
            feeBps: LAUNCH_FEE_BPS,
        };
        place.market = s.add_market(market).await.expect("stored");
        place
    }

    async fn server(&self, me: u32, life: Life) -> Service<Mortal<AnyStore>, MortalChain> {
        self.server_at(&self.url, me, life, 20).await
    }

    async fn server_at(&self, url: &str, me: u32, life: Life, looks: u32) -> Service<Mortal<AnyStore>, MortalChain> {
        let store = PgStore::open(url, CHAIN, self.exchange).await.expect("opens");
        let chain = EvmChain::start(self.net.config(self.exchange, OPERATOR)).await.expect("starts");
        let mut settings = Settings::new(CHAIN, self.exchange, self.net.first_block.load(Ordering::Relaxed));
        (settings.looks, settings.pause) = (looks, Duration::from_millis(50));
        Service::new(Mortal(AnyStore::Postgres(store), life.clone()), MortalChain(chain, life), settings, me)
    }

    fn order(&mut self, user: usize, yes: bool) -> (Order, Bytes) {
        self.order_at(user, yes, 50)
    }

    fn order_at(&mut self, user: usize, yes: bool, cents: u8) -> (Order, Bytes) {
        self.salt += 1;
        let o = Order {
            wallet: who(user),
            marketId: self.market,
            buy: true,
            yes,
            priceCents: cents,
            amount: 100 / u128::from(cents) * 100 * LOT,
            maxFeeBps: LAUNCH_FEE_BPS,
            expiry: self.ends,
            epoch: 0,
            salt: U256::from(self.salt),
        };
        let signature = sign(user, order_digest(&o, &self.domain));
        (o, signature)
    }

    async fn usdc_of(&self, wallet: Address) -> u64 {
        self.net.call(self.usdc, Calls::balanceOfCall { who: wallet }).await.to()
    }
}

/// The server is stopped before and after every single question it asks the database or Arc, from the arrival of an order to
/// the end of its match. Then another one starts, and the user sends the order again, not knowing what became of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs anvil, the compiled contract and Postgres"]
async fn stopped_at_any_step_a_match_happens_exactly_once() {
    let _one = ONE.lock().await;
    // The calls are boxed: without optimization they are too large for the stack of a test.
    let mut p = Box::pin(Place::new()).await;
    let (ann, ben) = (USER, USER + 1);
    let db = client(&p.url).await;
    let healthy = Box::pin(p.server(2, Life::default())).await;
    let (mut dropped_notes, mut found_notes, mut runs) = (0, 0, 0u64);
    for happens in [false, true] {
        for step in 1.. {
            assert!(step < 200, "it never ends");
            runs += 1;
            let (a, a_signed) = p.order(ann, true);
            let (b, b_signed) = p.order(ben, false);
            assert!(matches!(Box::pin(healthy.place(a.clone(), a_signed)).await, Ok(Placed::Accepted(_))));
            let nonce = healthy.chain.0.next_nonce().await.expect("answers");
            let money = (p.usdc_of(who(ann)).await, p.usdc_of(who(ben)).await, p.usdc_of(p.exchange).await);

            let life = Life::until(step, happens);
            let first = Box::pin(p.server(100 + step, life.clone())).await;
            let ended = life
                .live(async {
                    Box::pin(first.place(b.clone(), b_signed.clone())).await.expect("accepted");
                    Box::pin(first.work()).await.expect("works");
                })
                .await;
            drop(first);

            match healthy.store.0.pending().await.expect("answers") {
                Some(note) if note.released => found_notes += 1,
                Some(_) => dropped_notes += 1,
                None => {}
            }
            // The time of the turn passes.
            db.batch_execute("update exchange_sender set turn_until = clock_timestamp() where turn_until is not null")
                .await
                .expect("ok");
            let next = Box::pin(p.server(1_000 + step, Life::default())).await;
            Box::pin(next.place(b.clone(), b_signed)).await.expect("accepted, now or before");
            Box::pin(next.work()).await.expect("works");

            let at = format!("step {step}, {happens}");
            assert_eq!(next.store.0.pending().await, Ok(None), "{at}");
            assert_eq!(next.chain.0.next_nonce().await, Ok(nonce + 1), "{at}: one transaction");
            for o in [&a, &b] {
                let r = next.store.0.order(order_hash(o)).await.expect("answers").expect("no order is lost");
                assert_eq!((r.filled, r.closed), (o.amount, Some(Closed::Filled)), "{at}");
                assert_eq!(next.chain.0.order(r.hash, o.wallet).await.expect("answers").filled, Some(o.amount));
            }
            // Ben was the newer one and paid the fee, once.
            assert_eq!(p.usdc_of(who(ann)).await, money.0 - 1_000_000, "{at}");
            assert_eq!(p.usdc_of(who(ben)).await, money.1 - 1_010_000, "{at}");
            assert_eq!(p.usdc_of(p.exchange).await, money.2 + 2_010_000, "{at}");
            assert!(next.store.0.open_orders(p.market).await.expect("answers").is_empty());
            if ended.is_some() {
                assert!(step > 30, "{step}");
                break;
            }
        }
    }
    // It was really stopped in every state: with nothing written, with a match that was not released, and with one that was.
    assert!(dropped_notes > 4 && found_notes > 8, "{runs} {dropped_notes} {found_notes}");
    healthy.read_history().await.expect("reads");
    let events = healthy.store.0.events().await.expect("answers");
    assert_eq!(events.iter().filter(|e| matches!(e.what, What::Matched(_))).count() as u64, runs);
    println!("{runs} stops, {dropped_notes} with an unreleased match, {found_notes} with a released one");
}

/// The host pauses a server at any single question, with its connections cut, and wakes it up much later. Meanwhile another one
/// had the turn, finished what there was, and has a transaction of its own on the way. The first one goes on in the middle of
/// its work with answers from before.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs anvil, the compiled contract and Postgres"]
async fn paused_at_any_step_it_changes_nothing_when_it_goes_on() {
    let _one = ONE.lock().await;
    let mut p = Box::pin(Place::new()).await;
    let healthy = Box::pin(p.server_at(&p.url, 2, Life::default(), 2)).await;
    // It meets nobody, and nobody may close it.
    let (quiet, signed) = p.order_at(USER + 2, true, 1);
    healthy.place(quiet.clone(), signed).await.expect("accepted");
    let (mut runs, mut late_answers) = (0u64, 0);
    for happens in [false, true] {
        for step in 1.. {
            assert!(step < 200, "it never ends");
            let (ended, no_error) = Box::pin(one_pause(&mut p, &healthy, step, happens)).await;
            let r = healthy.store.0.order(order_hash(&quiet)).await.expect("answers").expect("is there");
            assert_eq!((r.filled, r.closed), (0, None), "step {step}, {happens}");
            runs += 1;
            late_answers += u32::from(!ended && no_error);
            if ended {
                assert!(step > 30, "{step}");
                break;
            }
        }
    }
    println!("{runs} pauses, {late_answers} went on to the end without an error");
}

/// Whether the server came to its end before that step, and whether it saw no error.
async fn one_pause(p: &mut Place, healthy: &Service<Mortal<AnyStore>, MortalChain>, step: u32, happens: bool) -> (bool, bool) {
    // The calls are boxed: without optimization they are too large for the stack of a test.
    let (ann, ben) = (USER, USER + 1);
    let db = client(&p.url).await;
    // The connections of the one that is paused have a name of their own.
    let (address, _) = p.url.rsplit_once('=').expect("a name");
    let url = format!("{address}=paused");
    let at = format!("step {step}, {happens}");
    let [(a, a_signed), (b, b_signed), (c, c_signed), (d, d_signed)] =
        [p.order(ann, true), p.order(ben, false), p.order(ann, true), p.order(ben, false)];
    Box::pin(healthy.place(a.clone(), a_signed)).await.expect("accepted");
    let nonce = healthy.chain.0.next_nonce().await.expect("answers");
    let money = (p.usdc_of(who(ann)).await, p.usdc_of(who(ben)).await, p.usdc_of(p.exchange).await);

    let life = Life::frozen_at(step, happens);
    let first = Box::pin(p.server_at(&url, 100 + step, life.clone(), 2)).await;
    let paused = tokio::spawn({
        let (b, signed) = (b.clone(), b_signed.clone());
        async move {
            let placed = Box::pin(first.place(b, signed)).await;
            (placed, Box::pin(first.work()).await)
        }
    });
    let ended = tokio::select! {
        () = life.frozen() => false,
        () = async { while !paused.is_finished() { tokio::time::sleep(Duration::from_millis(5)).await } } => true,
    };
    let pass = "select count(pg_terminate_backend(pid, 5000)) from pg_stat_activity where application_name = 'paused'";
    db.batch_execute(pass).await.expect("cut");
    db.batch_execute("update exchange_sender set turn_until = clock_timestamp() where turn_until is not null").await.expect("ok");

    // The other server finishes that match, and sends one more that gets no answer yet.
    Box::pin(healthy.place(b.clone(), b_signed)).await.expect("accepted, now or before");
    Box::pin(healthy.work()).await.expect("works");
    assert_eq!(healthy.chain.0.next_nonce().await, Ok(nonce + 1), "{at}");
    net_mining(p, false).await;
    Box::pin(healthy.place(c.clone(), c_signed)).await.expect("accepted");
    Box::pin(healthy.place(d.clone(), d_signed)).await.expect("accepted");
    Box::pin(healthy.work()).await.expect("works");
    let note = healthy.store.0.pending().await.expect("answers").expect("is there");
    assert!(note.released && note.nonce == nonce + 1, "{at}");

    life.thaw();
    let (_, result) = tokio::time::timeout(Duration::from_secs(20), paused).await.expect("in time").expect("no panic");
    let now = healthy.store.0.pending().await.expect("answers").expect("is there");
    assert_eq!((now.nonce, &now.job), (note.nonce, &note.job), "{at}: the other one's note stays");

    net_mining(p, true).await;
    Box::pin(healthy.work()).await.expect("works");
    assert_eq!(healthy.store.0.pending().await, Ok(None), "{at}");
    assert_eq!(healthy.chain.0.next_nonce().await, Ok(nonce + 2), "{at}: two matches, two transactions");
    for o in [&a, &b, &c, &d] {
        let r = healthy.store.0.order(order_hash(o)).await.expect("answers").expect("no order is lost");
        assert_eq!((r.filled, r.closed), (o.amount, Some(Closed::Filled)), "{at}");
    }
    assert_eq!(p.usdc_of(who(ann)).await, money.0 - 2_000_000, "{at}");
    assert_eq!(p.usdc_of(who(ben)).await, money.1 - 2_020_000, "{at}");
    assert_eq!(p.usdc_of(p.exchange).await, money.2 + 4_020_000, "{at}");
    (ended, result.is_ok())
}

/// Whether the private chain takes transactions into blocks at once.
async fn net_mining(p: &Place, on: bool) {
    p.net.raw("evm_setAutomine", json!([on])).await;
    if on {
        p.net.raw("evm_mine", json!([])).await;
    }
}

/// The real program, as somebody would start it. Killed without a warning when it is dropped.
struct Program {
    child: Child,
    http: Client,
}

const LISTEN: &str = "127.0.0.1:8798";
const SECRET: &str = "a-test-secret-of-36-characters-12345";
const SHOWN: &str = "Bearer a-test-secret-of-36-characters-12345";

impl Program {
    /// The program itself, which may end at once. `more` are further settings.
    fn spawn(net: &Net, exchange: Address, url: &str, log: &std::path::Path, more: &[(&str, String)]) -> Child {
        let out = std::fs::OpenOptions::new().create(true).append(true).open(log).expect("a log");
        Command::new(env!("CARGO_BIN_EXE_probex-server"))
            .env("EXCHANGE_RPC_URL", format!("http://127.0.0.1:{}", net.port))
            .env("EXCHANGE_ADDRESS", exchange.to_string())
            .env("EXCHANGE_FIRST_BLOCK", net.first_block.load(Ordering::Relaxed).to_string())
            .env("EXCHANGE_OPERATOR_KEY", KEYS[OPERATOR])
            .env("EXCHANGE_DATABASE_URL", url)
            .env("EXCHANGE_MARKET_REQUESTS", "on")
            .env("EXCHANGE_LISTEN", LISTEN)
            .env("EXCHANGE_WALLETS", [USER, USER + 1, USER + 2].map(|i| who(i).to_string()).join(","))
            .env("EXCHANGE_SITE_SECRET", SECRET)
            .env_remove("EXCHANGE_MARKETS")
            .env_remove("PORT")
            .env_remove("EXCHANGE_CLOSE_ORDERS_BEFORE")
            .envs(more.iter().map(|(name, value)| (name, value)))
            .stdout(Stdio::from(out.try_clone().expect("a log")))
            .stderr(Stdio::from(out))
            .spawn()
            .expect("the program was built")
    }

    async fn start(net: &Net, exchange: Address, url: &str, log: &std::path::Path) -> Self {
        Self::start_with(net, exchange, url, log, &[]).await
    }

    async fn start_with(net: &Net, exchange: Address, url: &str, log: &std::path::Path, more: &[(&str, String)]) -> Self {
        let child = Self::spawn(net, exchange, url, log, more);
        let show = HeaderMap::from_iter([(AUTHORIZATION, HeaderValue::from_static(SHOWN))]);
        let program = Self { child, http: Client::builder().default_headers(show).build().expect("a client") };
        for _ in 0..100 {
            if program.http.get(format!("http://{LISTEN}/v1/health")).send().await.is_ok() {
                return program;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("it did not start: {}", std::fs::read_to_string(log).unwrap_or_default());
    }

    async fn get(&self, path: &str) -> Value {
        let r = self.http.get(format!("http://{LISTEN}/v1/{path}")).send().await.expect("answers");
        serde_json::from_str(&r.text().await.expect("text")).expect("JSON")
    }

    async fn post(&self, path: &str, body: Value) -> (u16, Value) {
        let r = self.http.post(format!("http://{LISTEN}/v1/{path}")).body(body.to_string()).send().await.expect("answers");
        (r.status().as_u16(), serde_json::from_str(&r.text().await.expect("text")).expect("JSON"))
    }

    async fn until(&self, path: &str, what: &str, there: impl Fn(&Value) -> bool) -> Value {
        // A server that was killed while it was sending keeps the turn until it runs out, for 30 seconds at most.
        for _ in 0..800 {
            let now = self.get(path).await;
            if there(&now) {
                return now;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("{what} never happened: {}", self.get(path).await);
    }
}

impl Drop for Program {
    fn drop(&mut self) {
        self.child.kill().expect("it ran until now");
        self.child.wait().expect("ends");
    }
}

fn order_body(o: &Order, signature: &Bytes) -> Value {
    json!({ "order": {
        "wallet": o.wallet, "marketId": o.marketId, "buy": o.buy, "yes": o.yes, "priceCents": o.priceCents,
        "amount": o.amount.to_string(), "maxFeeBps": o.maxFeeBps, "expiry": o.expiry, "epoch": o.epoch.to_string(),
        "salt": o.salt.to_string(),
    }, "signature": signature })
}

/// What a wallet shows and signs, as in `mainnet/README.md`.
fn typed(exchange: Address, kind: &str, fields: &str, message: &Value) -> Value {
    // The order of the fields counts.
    let list = fields.split(',').map(|f| f.trim().split_once(' ').expect("a name and a type"));
    let list: Vec<Value> = list.map(|(n, t)| json!({ "name": n, "type": t })).collect();
    json!({
        "domain": { "name": "Probex Exchange", "version": "1", "chainId": CHAIN, "verifyingContract": exchange },
        "types": {
            "EIP712Domain": [
                { "name": "name", "type": "string" }, { "name": "version", "type": "string" },
                { "name": "chainId", "type": "uint256" }, { "name": "verifyingContract", "type": "address" },
            ],
            kind: list,
        },
        "primaryType": kind,
        "message": message,
    })
}

/// The owner adds a market with a signature another program makes, people place orders, and the server is killed twice: with a
/// match on its way to Arc, and between the result and the payout. The same orders are matched and everybody is paid.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs anvil, the compiled contract and Postgres"]
async fn a_killed_server_starts_again_with_the_same_orders_and_pays_everybody() {
    let _one = ONE.lock().await;
    let net = Net::start(PORT, CHAIN).await;
    let (usdc, exchange) = net.deploy().await;
    let url = new_tables().await;
    let log = std::env::temp_dir().join(format!("probex-restart-{}.log", std::process::id()));
    let server = Program::start(&net, exchange, &url, &log).await;
    // Neither a stranger nor a wallet that is not on the list gets in.
    let stranger = Client::new().get(format!("http://{LISTEN}/v1/health")).send().await.expect("answers");
    assert_eq!(stranger.status().as_u16(), 401);
    assert_eq!(server.get("health").await["tradingWallets"], 3);
    let now = server.get("rules").await["now"].as_u64().expect("a time");

    let ends = now + 86_400;
    let market = json!({
        "category": "economics", "question": "Will \"it\" rain – yes?", "rule": "YES if it rains.", "ifUnclear": "It is cancelled.",
        "sourceName": "The office", "sourceUrl": "https://office.example/a", "tradingEnds": ends, "closeTime": ends,
        "cancelTime": ends + 6 * 86_400, "disputeWindow": 86_400, "bond": "50000000", "feeBps": 100,
    });
    let fields = "category string,question string,rule string,ifUnclear string,sourceName string,sourceUrl string,\
        tradingEnds uint64,closeTime uint64,cancelTime uint64,disputeWindow uint64,bond uint128,feeBps uint16,validUntil uint64";
    let mut message = market.clone();
    message["validUntil"] = json!(now + 600);
    let data = typed(exchange, "AddMarket", fields, &message);
    let signature = net.raw("eth_signTypedData_v4", json!([who(PROPOSER), data])).await;
    let body = json!({ "market": market, "wallet": who(PROPOSER), "validUntil": now + 600, "signature": signature });
    let (status, added) = server.post("markets", body.clone()).await;
    assert_eq!(status, 201, "{added}");
    let id: B256 = serde_json::from_value(added["id"].clone()).expect("an id");
    // One that was a mistake.
    let mut wrong = body;
    wrong["market"]["question"] = json!("Will it rian?");
    message["question"] = json!("Will it rian?");
    let data = typed(exchange, "AddMarket", fields, &message);
    wrong["signature"] = net.raw("eth_signTypedData_v4", json!([who(PROPOSER), data])).await;
    let (_, mistake) = server.post("markets", wrong).await;
    let hide = json!({ "marketId": mistake["id"], "validUntil": now + 600 });
    let data = typed(exchange, "HideMarket", "marketId bytes32,validUntil uint64", &hide);
    let signature = net.raw("eth_signTypedData_v4", json!([who(PROPOSER), data])).await;
    let body = json!({ "wallet": who(PROPOSER), "validUntil": now + 600, "signature": signature });
    let path = format!("markets/{}/hide", mistake["id"].as_str().expect("an id"));
    assert_eq!(server.post(&path, body).await, (200, json!({ "result": "hidden" })));

    let domain = domain(CHAIN, exchange);
    let order = |user: usize, yes: bool, cents: u8, hundredths: u128, salt: u64| {
        let o = Order {
            wallet: who(user),
            marketId: id,
            buy: true,
            yes,
            priceCents: cents,
            amount: hundredths * LOT,
            maxFeeBps: LAUNCH_FEE_BPS,
            expiry: ends,
            epoch: 0,
            salt: U256::from(salt),
        };
        let signature = sign(user, order_digest(&o, &domain));
        (order_hash(&o), order_body(&o, &signature))
    };
    let (ann, ben, cem) = (USER, USER + 1, USER + 2);
    let usdc_of = async |user: usize| net.call(usdc, Calls::balanceOfCall { who: who(user) }).await.to::<u64>();
    let (a, a_body) = order(ann, true, 60, 1_000, 1);
    let (w, w_body) = order(cem, true, 30, 500, 2);
    let (_, not_listed) = order(PROPOSER, true, 30, 500, 9);
    assert_eq!(server.post("orders", not_listed).await, (403, json!({ "error": "not_invited" })));
    for body in [a_body, w_body] {
        assert_eq!(server.post("orders", body).await.0, 201);
    }

    // Ben meets 4 of Ann's 10 tokens. Arc takes the transaction and does not mine it, and the server is killed.
    net.raw("evm_setAutomine", json!([false])).await;
    let (b, b_body) = order(ben, false, 40, 400, 3);
    let waiting = tokio::spawn({
        let http = server.http.clone();
        async move { http.post(format!("http://{LISTEN}/v1/orders")).body(b_body.to_string()).send().await.is_ok() }
    });
    server.until(&format!("orders/{b}"), "the sending", |o| o["state"] == "sent").await;
    for _ in 0..100 {
        if net.raw("txpool_status", json!([])).await["pending"] == "0x1" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    drop(server);
    assert!(!waiting.await.expect("ends"), "it was killed before it answered");

    let server = Program::start(&net, exchange, &url, &log).await;
    let list = server.get("markets").await;
    assert_eq!((list["markets"].as_array().map(Vec::len), &list["markets"][0]["id"]), (Some(1), &json!(id)));
    for hash in [a, b] {
        let o = server.get(&format!("orders/{hash}")).await;
        assert_eq!((&o["state"], &o["filled"]), (&json!("sent"), &json!("0")));
    }
    assert_eq!(server.get(&format!("orders/{w}")).await["state"], "waiting");
    net.raw("evm_setAutomine", json!([true])).await;
    net.raw("evm_mine", json!([])).await;
    server.until(&format!("orders/{b}"), "the match", |o| o["state"] == "done").await;
    let o = server.get(&format!("orders/{a}")).await;
    assert_eq!((&o["state"], &o["filled"]), (&json!("waiting"), &json!("4000000")));
    assert_eq!(server.get(&format!("orders/{w}")).await["state"], "waiting");

    // The orders from before the end meet a new one: first the better price, then the other.
    let (d, d_body) = order(ben, false, 70, 1_100, 4);
    assert_eq!(server.post("orders", d_body).await.0, 201);
    for hash in [a, w, d] {
        server.until(&format!("orders/{hash}"), "the second match", |o| o["state"] == "done").await;
    }
    let spent = |tokens: u64, cents: u64| tokens * 1_000_000 * cents / 100;
    assert_eq!(usdc_of(ann).await, 1_000_000_000 - spent(10, 60));
    assert_eq!(usdc_of(cem).await, 1_000_000_000 - spent(5, 30));
    let paid = [spent(4, 40), spent(6, 40), spent(5, 70)];
    let fees: u64 = paid.iter().map(|p| p / 100).sum();
    let ben_has = 1_000_000_000 - paid.iter().sum::<u64>() - fees;
    assert_eq!(usdc_of(ben).await, ben_has);
    drop(server);

    // The result becomes final while no server runs. The next one pays as soon as it starts, without being asked.
    net.at(ends).await;
    net.send(PROPOSER, Some(exchange), Calls::proposeCall { marketId: id, outcome: 2 }.abi_encode()).await;
    net.at(ends + 86_400 + 60).await;
    net.send(PROPOSER, Some(exchange), Calls::finalizeCall { marketId: id }.abi_encode()).await;
    let server = Program::start(&net, exchange, &url, &log).await;
    server.until(&format!("markets/{id}"), "the payout", |m| m["locked"] == "0").await;
    assert_eq!(usdc_of(ben).await, ben_has + 15_000_000);
    assert_eq!(net.call(usdc, Calls::balanceOfCall { who: exchange }).await.to::<u64>(), fees);
    let nonce = net.raw("eth_getTransactionCount", json!([who(OPERATOR), "latest"])).await;
    assert_eq!(nonce, "0x3", "two matches and one payout");
    let portfolio = server.until(&format!("wallets/{}/portfolio", who(ben)), "the history", |p| p["complete"] == true).await;
    assert_eq!(portfolio["markets"][0]["history"]["paidOut"], "15000000");
    drop(server);
    let said = std::fs::read_to_string(&log).expect("a log");
    std::fs::remove_file(&log).expect("removed");
    assert!(said.starts_with("3 wallets may trade.") && !said.contains(SECRET), "{said}");
    assert!(said.contains("kept in the database") && !said.contains("55433") && !said.contains("probex_test"), "{said}");
}

/// A wallet cancelled its order, and then the database was put back to the moment before that.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs anvil, the compiled contract and Postgres"]
async fn after_a_restore_the_owner_closes_what_waits_before_anything_is_matched() {
    let _one = ONE.lock().await;
    let mut p = Place::new().await;
    let (ann, ben) = (USER, USER + 1);
    let log = std::env::temp_dir().join(format!("probex-restored-{}.log", std::process::id()));
    let ((a, a_signed), (b, b_signed)) = (p.order(ann, true), p.order(ben, false));
    let healthy = p.server(1, Life::default()).await;
    healthy.place(a.clone(), a_signed).await.expect("accepted");
    // What a restore does to a cancel: the order waits as before. Ben's order would match it at once.
    healthy.place(b.clone(), b_signed).await.expect("accepted");
    net_time(&p, 10).await;
    let now = healthy.chain.0.now().await.expect("answers");
    let close = [("EXCHANGE_CLOSE_ORDERS_BEFORE", now.to_string())];

    // Not paused: it does not start, and says why.
    let refused = Program::spawn(&p.net, p.exchange, &p.url, &log, &close).wait().expect("ends");
    let said = std::fs::read_to_string(&log).expect("a log");
    assert!(!refused.success() && said.contains("would close 2 waiting orders") && said.contains("paused"), "{said}");
    let nonce = healthy.chain.0.next_nonce().await;
    for o in [&a, &b] {
        assert_eq!(healthy.store.0.order(order_hash(o)).await.expect("answers").expect("is there").closed, None);
    }

    let pause = async |on: bool| {
        p.net.send(PAUSER, Some(p.exchange), Calls::setPausedCall { paused: on }.abi_encode()).await;
    };
    pause(true).await;
    let server = Program::start_with(&p.net, p.exchange, &p.url, &log, &close).await;
    assert!(std::fs::read_to_string(&log).expect("a log").contains("2 waiting orders from before"));
    pause(false).await;
    // It goes on: two new orders match, and the old ones never do.
    for (user, yes) in [(ann, true), (ben, false)] {
        let (o, signature) = p.order(user, yes);
        assert_eq!(server.post("orders", order_body(&o, &signature)).await.0, 201);
    }
    for o in [&a, &b] {
        let view = server.get(&format!("orders/{}", order_hash(o))).await;
        assert_eq!((&view["state"], &view["reason"], &view["filled"]), (&json!("closed"), &json!("cancelled"), &json!("0")));
    }
    assert_eq!(healthy.chain.0.next_nonce().await, nonce.map(|n| n + 1), "one match");
    drop(server);
    // The setting is still there at the next start, and the exchange is not paused.
    drop(Program::start_with(&p.net, p.exchange, &p.url, &log, &close).await);
    std::fs::remove_file(&log).expect("removed");
}

/// Time passes on the private chain.
async fn net_time(p: &Place, seconds: u64) {
    let newest = p.net.raw("eth_getBlockByNumber", json!(["latest", false])).await;
    let now: U256 = serde_json::from_value(newest["timestamp"].clone()).expect("a time");
    p.net.at(now.to::<u64>() + seconds).await;
}
