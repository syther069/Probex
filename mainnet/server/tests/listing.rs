//! Markets that the owner adds and hides with a signature, over the JSON.

mod common;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use alloy::primitives::{Address, B256, Bytes};
use alloy::signers::local::PrivateKeySigner;
use alloy::transports::http::reqwest::Client;
use common::stores::AnyStore;
use common::{CHAIN, EXCHANGE, Fake, Post, START, Smart, Town, sign, user};
use probex_core::domain;
use probex_server::api::App;
use probex_server::listing::{MOST_VALID, add_digest, hide_digest};
use probex_server::seed::Entry;
use probex_server::store::{Job, Pending};
use probex_server::{Closed, Service, Settings, Store};
use serde_json::{Value, json};

struct Desk {
    town: Town,
    app: Arc<App<AnyStore, Fake>>,
    url: String,
    http: Client,
    owner: PrivateKeySigner,
}

fn entry() -> Entry {
    Entry {
        category: "sports".into(),
        question: "Does \"A\" win – yes or no?".into(),
        rule: "YES if A wins.".into(),
        if_unclear: "It is cancelled.".into(),
        source_name: "The league".into(),
        source_url: "https://league.example/a".into(),
        trading_ends: START + 1_000,
        close_time: START + 2_000,
        cancel_time: START + 2_000 + 5 * 86_400,
        dispute_window: 86_400,
        bond: 50_000_000,
    }
}

fn add_body(e: &Entry, fee: u16, until: u64, wallet: Address, signature: Bytes) -> Value {
    let mut market = serde_json::to_value(e).expect("JSON");
    market["bond"] = json!(e.bond.to_string());
    market["feeBps"] = json!(fee);
    json!({ "market": market, "wallet": wallet, "validUntil": until, "signature": signature })
}

impl Desk {
    async fn new(on: bool) -> Self {
        let town = Town::new().await;
        let owner = user(50);
        town.chain.lock().proposer = Some(owner.address());
        let mut settings = Settings { market_requests: on, ..Settings::new(CHAIN, EXCHANGE, common::FIRST) };
        (settings.looks, settings.pause) = (2, Duration::from_millis(1));
        let app = App::start(Service::new(town.store.clone(), town.chain.clone(), settings, 1), Address::ZERO);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a free port");
        let url = format!("http://{}", listener.local_addr().expect("has one"));
        let service = app.router().into_make_service_with_connect_info::<SocketAddr>();
        tokio::spawn(async move { axum::serve(listener, service).await });
        Self { town, app, url, http: Client::new(), owner }
    }

    async fn post(&self, path: &str, body: &Value) -> (u16, Value) {
        let r = self.http.post(format!("{}{path}", self.url)).body(body.to_string()).send().await.expect("answers");
        (r.status().as_u16(), serde_json::from_str(&r.text().await.expect("text")).expect("always JSON"))
    }

    fn signed(&self, e: &Entry, fee: u16, until: u64) -> Value {
        let signature = sign(&self.owner, add_digest(e, fee, until, &domain(CHAIN, EXCHANGE)));
        add_body(e, fee, until, self.owner.address(), signature)
    }

    async fn add(&self, e: &Entry) -> (u16, Value) {
        self.post("/v1/markets", &self.signed(e, 100, START + 600)).await
    }

    async fn hide(&self, id: B256) -> (u16, Value) {
        let signature = sign(&self.owner, hide_digest(id, START + 600, &domain(CHAIN, EXCHANGE)));
        let body = json!({ "wallet": self.owner.address(), "validUntil": START + 600, "signature": signature });
        self.post(&format!("/v1/markets/{id}/hide"), &body).await
    }

    async fn listed(&self) -> usize {
        self.town.store.all_markets().await.expect("answers").len()
    }
}

fn code(answer: &(u16, Value)) -> (u16, &str) {
    (answer.0, answer.1["error"].as_str().unwrap_or("none"))
}

fn id_of(answer: &(u16, Value)) -> B256 {
    serde_json::from_value(answer.1["id"].clone()).expect("an id")
}

#[tokio::test]
async fn the_owner_adds_a_market_and_people_trade_in_it() {
    let mut d = Desk::new(true).await;
    let first = d.add(&entry()).await;
    assert_eq!(first.0, 201, "{}", first.1);
    let m = &first.1["market"];
    assert_eq!(
        (&m["question"], &m["status"], &m["trading"]),
        (&json!("Does \"A\" win – yes or no?"), &json!("new"), &json!(true))
    );
    assert_eq!((&m["id"], &m["bond"], &m["feeBps"]), (&first.1["id"], &json!("50000000"), &json!(100)));
    // Again, and at the same moment: nothing changes.
    let same = entry();
    let (a, b) = tokio::join!(d.add(&same), d.add(&same));
    assert_eq!((a.0, b.0, id_of(&a), d.listed().await), (200, 200, id_of(&first), 2));
    let list: Value = {
        let r = d.http.get(format!("{}/v1/markets", d.url)).send().await.expect("answers");
        serde_json::from_str(&r.text().await.expect("text")).expect("JSON")
    };
    assert_eq!(list["markets"][0]["id"], first.1["id"], "at once, and the one without words is not shown");

    d.town.id = id_of(&first);
    for (who, yes) in [(0, true), (1, false)] {
        let mut o = d.town.order(who, true, yes, 50, 200);
        o.expiry = START + 900;
        let signature = d.town.sign(who, &o);
        d.app.service.place(o, signature).await.expect("accepted");
    }
    d.app.service.work().await.expect("works");
    assert_eq!(d.town.tokens(0), (2_000_000, 0));
    // Now people have tokens in it, so it stays.
    assert_eq!(code(&d.hide(d.town.id).await), (409, "has_matches"));
    // Also when the node that answers does not know the match yet.
    d.town.chain.lock().status.clear();
    assert_eq!(code(&d.hide(d.town.id).await), (409, "has_matches"));
    assert_eq!(d.listed().await, 2);
}

#[tokio::test]
async fn only_the_exact_words_signed_by_the_proposer_for_this_exchange_and_a_short_time_count() {
    let d = Desk::new(true).await;
    let good = d.signed(&entry(), 100, START + 600);
    let domain = domain(CHAIN, EXCHANGE);
    // Every field is part of what was signed.
    for (field, value) in [
        ("category", json!("culture")),
        ("question", json!("Does A win?")),
        ("rule", json!("YES if A loses.")),
        ("ifUnclear", json!("Nobody knows.")),
        ("sourceName", json!("Another league")),
        ("sourceUrl", json!("https://league.example/b")),
        ("tradingEnds", json!(START + 1_001)),
        ("closeTime", json!(START + 2_001)),
        ("cancelTime", json!(START + 2_001 + 5 * 86_400)),
        ("disputeWindow", json!(86_401)),
        ("bond", json!("50000001")),
    ] {
        let mut changed = good.clone();
        assert_ne!(changed["market"][field], value);
        changed["market"][field] = value;
        assert_eq!(code(&d.post("/v1/markets", &changed).await), (422, "bad_signature"), "{field}");
    }
    let mut later = good.clone();
    later["validUntil"] = json!(START + 601);
    assert_eq!(code(&d.post("/v1/markets", &later).await), (422, "bad_signature"));

    // Another chain, another exchange, another kind of request.
    for other in [probex_core::domain(CHAIN + 1, EXCHANGE), probex_core::domain(CHAIN, Address::repeat_byte(1))] {
        let signature = sign(&d.owner, add_digest(&entry(), 100, START + 600, &other));
        let body = add_body(&entry(), 100, START + 600, d.owner.address(), signature);
        assert_eq!(code(&d.post("/v1/markets", &body).await), (422, "bad_signature"));
    }
    let hide = json!({ "wallet": d.owner.address(), "validUntil": START + 600, "signature": good["signature"] });
    assert_eq!(code(&d.post(&format!("/v1/markets/{}/hide", d.town.id), &hide).await), (422, "bad_signature"));

    // Somebody else, with their own name and with the owner's.
    let stranger = user(51);
    let theirs = sign(&stranger, add_digest(&entry(), 100, START + 600, &domain));
    let body = add_body(&entry(), 100, START + 600, stranger.address(), theirs.clone());
    assert_eq!(code(&d.post("/v1/markets", &body).await), (403, "not_proposer"));
    let body = add_body(&entry(), 100, START + 600, d.owner.address(), theirs);
    assert_eq!(code(&d.post("/v1/markets", &body).await), (422, "bad_signature"));

    // The time.
    assert_eq!(code(&d.post("/v1/markets", &d.signed(&entry(), 100, START)).await), (422, "signature_expired"));
    let long = d.signed(&entry(), 100, START + MOST_VALID + 1);
    assert_eq!(code(&d.post("/v1/markets", &long).await), (422, "valid_too_long"));
    assert_eq!(d.listed().await, 1);

    // The role is asked of Arc each time, and without Arc nothing is added.
    d.town.chain.lock().proposer = None;
    assert_eq!(code(&d.post("/v1/markets", &good).await), (403, "not_proposer"));
    d.town.chain.lock().offline = true;
    assert_eq!(code(&d.post("/v1/markets", &good).await), (503, "arc_unavailable"));
    d.town.chain.lock().offline = false;
    assert_eq!(d.listed().await, 1);
    d.town.chain.lock().proposer = Some(d.owner.address());
    let longest = d.signed(&entry(), 100, START + MOST_VALID);
    assert_eq!(d.post("/v1/markets", &longest).await.0, 201);
}

#[tokio::test]
async fn a_market_nobody_could_trade_or_settle_is_refused_with_its_reason() {
    let d = Desk::new(true).await;
    type Change = fn(&mut Entry);
    let cases: [(&str, Change); 13] = [
        ("bad_words", |e| e.category = "weather".into()),
        ("bad_words", |e| e.question = String::new()),
        ("bad_words", |e| e.question = "two\nlines".into()),
        ("bad_words", |e| e.rule = "x".repeat(2_001)),
        ("bad_words", |e| e.source_url = "http://league.example".into()),
        ("bad_times", |e| e.trading_ends = e.close_time + 1),
        ("bad_times", |e| e.close_time = START + 367 * 86_400),
        ("bad_dispute_window", |e| e.dispute_window = 86_399),
        ("bad_bond", |e| e.bond = 24_999_999),
        ("bad_bond", |e| e.bond = u64::MAX),
        ("bad_cancel_time", |e| e.cancel_time = e.close_time + 4 * 86_400 - 1),
        ("bad_cancel_time", |e| e.cancel_time = u64::MAX),
        ("trading_ended", |e| e.trading_ends = START),
    ];
    for (expected, change) in cases {
        let mut e = entry();
        change(&mut e);
        assert_eq!(code(&d.add(&e).await), (422, expected));
    }
    assert_eq!(code(&d.post("/v1/markets", &d.signed(&entry(), 99, START + 600)).await), (422, "bad_fee"));
    let mut strange = d.signed(&entry(), 100, START + 600);
    strange["market"]["note"] = json!("not signed");
    assert_eq!(code(&d.post("/v1/markets", &strange).await), (400, "bad_request"));
    let mut number = d.signed(&entry(), 100, START + 600);
    number["market"]["bond"] = json!(50_000_000);
    assert_eq!(code(&d.post("/v1/markets", &number).await), (400, "bad_request"));
    assert_eq!(d.listed().await, 1);
    // The longest words fit, also when every character is written as an escape.
    let mut e = entry();
    (e.question, e.rule, e.if_unclear) = ("🎲".repeat(300), "🎲".repeat(2_000), "🎲".repeat(1_000));
    let body = d.signed(&e, 100, START + 600).to_string().replace('🎲', "\\ud83c\\udfb2");
    let r = d.http.post(format!("{}/v1/markets", d.url)).body(body).send().await.expect("answers");
    assert_eq!(r.status().as_u16(), 201);
}

#[tokio::test]
async fn a_hidden_market_closes_its_orders_and_never_comes_back() {
    let mut d = Desk::new(true).await;
    let id = id_of(&d.add(&entry()).await);
    d.town.id = id;
    let mut o = d.town.order(0, true, true, 50, 200);
    o.expiry = START + 900;
    let signature = d.town.sign(0, &o);
    d.app.service.place(o.clone(), signature).await.expect("accepted");
    assert_eq!(d.hide(id).await, (200, json!({ "result": "hidden" })));
    assert_eq!(d.hide(id).await, (200, json!({ "result": "not_listed" })));
    assert_eq!(d.hide(B256::repeat_byte(9)).await, (200, json!({ "result": "not_listed" })));
    let r = d.town.store.order(probex_core::order_hash(&o)).await.expect("answers").expect("is there");
    assert_eq!((r.filled, r.closed), (0, Some(Closed::Expired)));
    let gone = d.http.get(format!("{}/v1/markets/{id}", d.url)).send().await.expect("answers");
    assert_eq!(gone.status().as_u16(), 404);
    o.salt += alloy::primitives::U256::ONE;
    let signature = d.town.sign(0, &o);
    assert_eq!(d.app.service.place(o, signature).await, Err(probex_server::Reject::UnknownMarket));
    // The signature that added it is still good for some minutes, and brings nothing back.
    assert_eq!(code(&d.add(&entry()).await), (409, "market_hidden"));
    // The way to correct a mistake: a new market with other words.
    let mut right = entry();
    right.question.push('!');
    assert_eq!(d.add(&right).await.0, 201);
}

/// The server of the desk looks for work by itself too, so it may have the turn for a moment.
async fn take(store: &impl Store, who: u64) {
    for _ in 0..500 {
        if store.take_turn(who, Duration::from_secs(30)).await.expect("answers") {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the turn never became free");
}

/// The answer once nobody else has the turn.
async fn hide_when_free(d: &Desk, id: B256) -> (u16, Value) {
    for _ in 0..500 {
        let answer = d.hide(id).await;
        if answer.0 != 503 {
            return answer;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("it stays busy");
}

#[tokio::test]
async fn a_market_is_not_hidden_while_a_match_is_on_its_way_or_another_server_sends() {
    let mut d = Desk::new(true).await;
    let id = d.town.id;
    for (who, yes) in [(0, true), (1, false)] {
        let o = d.town.order(who, true, yes, 50, 200);
        let signature = d.town.sign(who, &o);
        d.town.server(2).place(o, signature).await.expect("accepted");
    }
    d.town.chain.lock().post = Post::Silent;
    d.town.server(2).work().await.expect("works");
    assert_eq!(code(&d.hide(id).await), (503, "busy"));
    d.town.chain.lock().post = Post::Mined;
    d.town.chain.mine();
    d.town.server(2).work().await.expect("works");
    assert_eq!(code(&hide_when_free(&d, id).await), (409, "has_matches"));

    let other = id_of(&d.add(&entry()).await);
    let store = &d.town.store;
    take(store, 77).await;
    assert_eq!(code(&d.hide(other).await), (503, "busy"));
    // A match of another market that waits is no reason.
    let job = Job::Match { market: id, taker: B256::ZERO, makers: Vec::new() };
    let note = Pending { job, before: Vec::new(), call: Bytes::new(), nonce: 99, sent: Vec::new(), since: 0, released: true };
    assert_eq!(store.set_pending(77, Some(note.clone())).await, Ok(true));
    store.end_turn(77).await.expect("ends");
    assert_eq!(hide_when_free(&d, other).await.0, 200);
    assert_eq!(store.pending().await, Ok(Some(note)), "and stays as it was");
    // The turn is free again.
    take(store, 78).await;
}

#[tokio::test]
async fn a_smart_wallet_can_be_the_proposer() {
    let d = Desk::new(true).await;
    let safe = Address::repeat_byte(0x5a);
    {
        let mut w = d.town.chain.lock();
        w.proposer = Some(safe);
        w.smart.insert(safe, Smart::Honest(d.owner.address()));
    }
    let mut body = d.signed(&entry(), 100, START + 600);
    assert_eq!(code(&d.post("/v1/markets", &body).await), (403, "not_proposer"));
    body["wallet"] = json!(safe);
    assert_eq!(d.post("/v1/markets", &body).await.0, 201);
}

#[tokio::test]
async fn without_the_setting_nobody_adds_or_hides() {
    let d = Desk::new(false).await;
    assert_eq!(code(&d.add(&entry()).await), (403, "switched_off"));
    assert_eq!(code(&d.hide(d.town.id).await), (403, "switched_off"));
    assert_eq!(d.listed().await, 1);
}
