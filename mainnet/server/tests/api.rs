//! The JSON over a real connection, with the chain in memory.

mod common;

use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use alloy::primitives::{Address, B256};
use alloy::transports::http::reqwest::Client;
use common::stores::{AnyStore, Moody};
use common::{EXCHANGE, Fake, Post, START, TOKEN, Town};
use probex_core::{Order, Terms, order_hash};
use probex_server::api::App;
use probex_server::chain::{MarketStatus, Outcome};
use probex_server::service::{Reject, WorkError};
use probex_server::{Service, Settings, Store, seed};
use serde_json::{Value, json};

struct Site {
    town: Town,
    app: Arc<App<AnyStore, Fake>>,
    url: String,
    http: Client,
}

fn terms() -> Terms {
    Terms {
        category: "economics".into(),
        question: "Will it rain?".into(),
        rule: "YES if it rains. NO if it does not.".into(),
        if_unclear: "The market is cancelled.".into(),
        source_name: "The weather office".into(),
        source_url: "https://weather.example/today".into(),
    }
}

impl Site {
    async fn new() -> Self {
        let town = Town::new().await;
        town.words(terms()).await;
        Self::with(town).await
    }

    async fn with(town: Town) -> Self {
        let mut settings = Settings::new(common::CHAIN, EXCHANGE, common::FIRST);
        (settings.looks, settings.pause) = (2, Duration::from_millis(1));
        let app = App::start(Service::new(town.store.clone(), town.chain.clone(), settings, 1), Address::repeat_byte(0x36));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a free port");
        let url = format!("http://{}", listener.local_addr().expect("has one"));
        let service = app.router().into_make_service_with_connect_info::<SocketAddr>();
        tokio::spawn(async move { axum::serve(listener, service).await });
        Self { town, app, url, http: Client::new() }
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        let r = self.http.get(format!("{}{path}", self.url)).send().await.expect("answers");
        assert_eq!(r.headers()["cache-control"], "no-store");
        (r.status().as_u16(), serde_json::from_str(&r.text().await.expect("text")).expect("always JSON"))
    }

    async fn post(&self, path: &str, body: String) -> (u16, Value) {
        let r = self.http.post(format!("{}{path}", self.url)).body(body).send().await.expect("answers");
        (r.status().as_u16(), serde_json::from_str(&r.text().await.expect("text")).expect("always JSON"))
    }

    fn body(&self, who: usize, o: &Order) -> Value {
        json!({ "order": {
            "wallet": o.wallet, "marketId": o.marketId, "buy": o.buy, "yes": o.yes, "priceCents": o.priceCents,
            "amount": o.amount.to_string(), "maxFeeBps": o.maxFeeBps, "expiry": o.expiry, "epoch": o.epoch.to_string(),
            "salt": o.salt.to_string(),
        }, "signature": self.town.sign(who, o) })
    }

    async fn place(&self, who: usize, o: &Order) -> (u16, Value) {
        self.post("/v1/orders", self.body(who, o).to_string()).await
    }

    fn market(&self) -> String {
        format!("/v1/markets/{}", self.town.id)
    }
}

#[tokio::test]
async fn a_market_shows_its_words_and_only_prices_that_wait() {
    let mut s = Site::new().await;
    let (status, m) = s.get(&s.market()).await;
    assert_eq!(
        (status, &m["question"], &m["status"], &m["trading"]),
        (200, &json!("Will it rain?"), &json!("new"), &json!(true))
    );
    assert_eq!(m["termsText"], json!(terms().text()));
    assert_eq!((&m["book"], &m["lastMatch"], &m["volume"]), (&json!({ "bids": [], "asks": [] }), &Value::Null, &json!("0")));
    assert_eq!((&m["feeBps"], &m["bond"], &m["locked"]), (&json!(100), &json!("50000000"), &json!("0")));

    // A buy of YES at 40, another at 40, and a buy of NO at 55, which is a sale of YES at 45.
    for (who, yes, cents) in [(0, true, 40), (1, true, 40), (2, false, 55)] {
        let o = s.town.order(who, true, yes, cents, 300);
        let (status, answer) = s.place(who, &o).await;
        assert_eq!((status, &answer["order"]["state"]), (201, &json!("waiting")));
    }
    let (_, m) = s.get(&s.market()).await;
    let book = json!({ "bids": [{ "cents": 40, "amount": "6000000" }], "asks": [{ "cents": 45, "amount": "3000000" }] });
    assert_eq!((&m["book"], &m["lastMatch"]), (&book, &Value::Null));
    let (_, list) = s.get("/v1/markets").await;
    assert_eq!(list["markets"][0]["book"], book, "a new order is in the list at once");

    // An end time that passed, and then the end of trading: nothing waits any more.
    s.town.chain.lock().now = START + 86_400;
    let (_, m) = s.get(&s.market()).await;
    assert_eq!((&m["trading"], &m["book"]), (&json!(false), &json!({ "bids": [], "asks": [] })));
}

#[tokio::test]
async fn two_orders_match_and_both_sides_see_what_happened() {
    let mut s = Site::new().await;
    let a = s.town.order(0, true, true, 40, 1_000);
    let (_, first) = s.place(0, &a).await;
    assert_eq!((&first["hash"], &first["order"]["filled"]), (&json!(order_hash(&a)), &json!("0")));
    let b = s.town.order(1, true, false, 65, 400);
    let (status, second) = s.place(1, &b).await;
    let order = &second["order"];
    assert_eq!((status, &order["state"], &order["filled"]), (201, &json!("done"), &json!("4000000")));
    let fill = &order["fills"][0];
    assert_eq!((&fill["cents"], &fill["usdc"], &fill["fee"]), (&json!(60), &json!("2400000"), &json!("24000")));
    assert!(fill["tx"].is_string());
    // The same request again changes nothing.
    assert_eq!(s.place(1, &b).await, (200, second.clone()));

    let (_, mine) = s.get(&format!("/v1/orders/{}", order_hash(&a))).await;
    assert_eq!(
        (&mine["state"], &mine["filled"], &mine["fills"][0]["usdc"]),
        (&json!("waiting"), &json!("4000000"), &json!("1600000"))
    );
    assert_eq!((&mine["fills"][0]["cents"], &mine["fills"][0]["fee"]), (&json!(40), &json!("0")));
    let (_, w) = s.get(&format!("/v1/wallets/{}/markets/{}", a.wallet, s.town.id)).await;
    assert_eq!(
        (&w["yes"], &w["no"], &w["usdc"], &w["openOrders"]),
        (&json!("4000000"), &json!("0"), &json!("998400000"), &json!(1))
    );
    // The rest: 6 tokens at 40 cents, 1% fee, and one unit of rounding for each waiting order it can meet.
    assert_eq!((&w["needed"], &w["boughtToday"], &w["epoch"]), (&json!("2424020"), &json!("4000000"), &json!("0")));
    let (_, m) = s.get(&s.market()).await;
    assert_eq!((&m["volume"], &m["lastMatch"]["yesCents"], &m["locked"]), (&json!("4000000"), &json!(40), &json!("4000000")));

    // Cancel the rest.
    let h = order_hash(&a);
    let path = format!("/v1/orders/{h}/cancel");
    let wrong = json!({ "signature": s.town.sign_cancel(1, h) }).to_string();
    assert_eq!(s.post(&path, wrong).await, (422, json!({ "error": "bad_signature" })));
    let right = json!({ "signature": s.town.sign_cancel(0, h) }).to_string();
    assert_eq!(s.post(&path, right.clone()).await, (200, json!({ "result": "cancelled" })));
    assert_eq!(s.post(&path, right).await, (200, json!({ "result": "cancelled" })));
    let (_, mine) = s.get(&format!("/v1/orders/{h}")).await;
    assert_eq!((&mine["state"], &mine["reason"]), (&json!("closed"), &json!("cancelled")));
    let (_, open) = s.get(&format!("/v1/wallets/{}/orders", a.wallet)).await;
    assert_eq!(open, json!({ "orders": [] }));
}

/// Written down, on its way, and done on Arc are three different things.
#[tokio::test]
async fn the_state_says_how_far_a_match_is() {
    let mut s = Site::new().await;
    let a = s.town.order(0, true, true, 50, 200);
    s.place(0, &a).await;
    s.town.chain.lock().post = Post::Silent;
    let b = s.town.order(1, true, false, 50, 200);
    let (_, answer) = s.place(1, &b).await;
    assert_eq!((&answer["order"]["state"], &answer["order"]["filled"]), (&json!("sent"), &json!("0")));
    let path = format!("/v1/orders/{}", order_hash(&a));
    assert_eq!(s.get(&path).await.1["state"], json!("sent"), "the other side too");

    // The same note before it is released.
    let mut note = s.town.store.pending().await.expect("answers").expect("under way");
    note.released = false;
    while !s.town.store.take_turn(9, Duration::from_secs(5)).await.expect("answers") {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    s.town.store.set_pending(9, Some(note.clone())).await.expect("answers");
    assert_eq!(s.get(&path).await.1["state"], json!("matched"));
    note.released = true;
    s.town.store.set_pending(9, Some(note)).await.expect("answers");
    s.town.store.end_turn(9).await.expect("answers");

    // Arc takes it. Asking is enough to make the server look.
    s.town.chain.lock().post = Post::Mined;
    s.town.chain.mine();
    for _ in 0..200 {
        if s.get(&path).await.1["state"] == json!("done") {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("nobody looked");
}

#[tokio::test]
async fn what_is_refused_has_a_code_and_never_a_text_from_inside() {
    let mut s = Site::new().await;
    let good = s.town.order(0, true, true, 50, 1_000);
    let code = |c: &str| json!({ "error": c });
    let change = |s: &Site, field: &str, value: Value| {
        let mut b = s.body(0, &good);
        b["order"][field] = value;
        b.to_string()
    };
    for (field, value) in [
        ("amount", json!(10_000_000)),
        ("amount", json!("1e7")),
        ("amount", json!("10.5")),
        ("amount", json!("-1")),
        ("amount", json!("")),
        ("amount", json!("999999999999999999999999999999999999999999")),
        ("priceCents", json!(50.5)),
        ("priceCents", json!(300)),
        ("wallet", json!("0x12")),
        ("extra", json!(1)),
    ] {
        assert_eq!(s.post("/v1/orders", change(&s, field, value.clone())).await, (400, code("bad_request")), "{field} {value}");
    }
    for (field, value, status, why) in [
        ("amount", json!("10000001"), 422, "bad_amount"),
        ("priceCents", json!(0), 422, "bad_price"),
        ("amount", json!("1000000000"), 422, "too_large"),
        ("amount", json!("100000"), 422, "too_small"),
        ("maxFeeBps", json!(99), 422, "fee_too_high"),
        ("epoch", json!("1"), 422, "cancelled"),
        ("salt", json!("5"), 422, "bad_signature"),
        ("marketId", json!(B256::repeat_byte(9)), 404, "unknown_market"),
        ("expiry", json!(START), 422, "expired"),
    ] {
        assert_eq!(s.post("/v1/orders", change(&s, field, value)).await, (status, code(why)));
    }
    assert_eq!(s.post("/v1/orders", "x".repeat(30_000)).await, (413, code("too_long")));
    assert_eq!(s.post("/v1/orders", "{".into()).await, (400, code("bad_request")));
    for path in ["/", "/v1/markets/1", "/v1/orders/0x12", "/v1/wallets/me/orders", "/v1/wallets/me/portfolio", "/v2/markets"] {
        assert_eq!(s.get(path).await, (404, code("not_found")), "{path}");
    }
    assert_eq!(s.get(&format!("/v1/markets/{}", B256::repeat_byte(9))).await, (404, code("not_found")));
    assert_eq!(s.post("/v1/rules", "{}".into()).await, (405, json!({ "error": "not_found" })));
    // `listing.rs` tries the requests for markets. Here they are off, as in every server that was not told otherwise.
    assert_eq!(s.post("/v1/markets", "{}".into()).await, (400, json!({ "error": "bad_request" })));
    // No money, no permission, Arc away.
    s.town.chain.lock().approved.insert(good.wallet, 0);
    assert_eq!(s.place(0, &good).await, (422, code("not_enough_approval")));
    s.town.chain.lock().offline = true;
    assert_eq!(s.place(0, &good).await, (503, code("arc_unavailable")));
    assert_eq!(s.get(&s.market()).await, (503, code("arc_unavailable")));
}

#[tokio::test]
async fn one_caller_cannot_ask_without_end() {
    let s = Site::new().await;
    let mut last = 0;
    for _ in 0..301 {
        last = s.post("/v1/orders", "{}".into()).await.0;
    }
    assert_eq!(last, 429);
    assert_eq!(s.get(&s.market()).await.0, 200, "reading goes on");
}

/// A restart with the same chain: the same volume and the same portfolio, as soon as the events are read. Before that, "not
/// known".
#[tokio::test]
async fn a_restart_loses_no_history_and_says_when_it_is_not_known() {
    let mut s = Site::new().await;
    let (a, b) = (s.town.order(0, true, true, 40, 1_000), s.town.order(1, true, false, 65, 400));
    s.place(0, &a).await;
    s.place(1, &b).await;
    let path = format!("/v1/wallets/{}/portfolio", b.wallet);
    let (_, mut before) = s.get(&path).await;
    assert_eq!((&before["complete"], &before["held"], &before["usdc"]), (&json!(true), &json!("0"), &json!("997576000")));
    let history = &before["markets"][0]["history"];
    assert_eq!(history["no"], json!({ "bought": "4000000", "paid": "2400000", "sold": "0", "got": "0", "fees": "24000" }));
    let line = &history["lines"][0];
    assert_eq!(
        (&line["kind"], &line["no"], &line["cents"], &line["fee"]),
        (&json!("buy"), &json!("4000000"), &json!(60), &json!("24000"))
    );
    // Everything the wallet needs to cancel on Arc without us.
    let (_, mine) = s.get(&format!("/v1/wallets/{}/portfolio", a.wallet)).await;
    let o = &mine["orders"][0];
    assert_eq!((&o["maxFeeBps"], &o["epoch"], &o["salt"]), (&json!(100), &json!("0"), &json!(a.salt.to_string())));

    s.town.restart().await;
    s.town.words(terms()).await;
    s.town.chain.lock().log_reads = Some(0);
    let s = Site::with(s.town).await;
    let (_, m) = s.get(&s.market()).await;
    assert_eq!((&m["volume"], &m["lastMatch"], &m["locked"]), (&Value::Null, &Value::Null, &json!("4000000")));
    let (_, p) = s.get(&path).await;
    assert_eq!(
        (&p["complete"], &p["markets"][0]["no"], &p["markets"][0]["history"]),
        (&json!(false), &json!("4000000"), &Value::Null)
    );
    // The node answers again. Asking is enough.
    s.town.chain.lock().log_reads = None;
    for _ in 0..200 {
        let (_, p) = s.get(&path).await;
        if p["complete"] == json!(true) {
            // Only the waiting orders are gone: this list is in memory.
            before["markets"][0]["market"]["book"]["bids"] = json!([]);
            assert_eq!(p, before);
            assert_eq!(s.get(&s.market()).await.1["volume"], json!("4000000"));
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("never read");
}

/// Whoever looks at the numbers sees to it that winners are paid.
#[tokio::test]
async fn looking_at_the_analytics_pays_the_winners_too() {
    let mut s = Site::new().await;
    let (a, b) = (s.town.order(0, true, true, 50, 200), s.town.order(1, true, false, 50, 200));
    s.place(0, &a).await;
    s.place(1, &b).await;
    {
        let mut w = s.town.chain.lock();
        w.now = s.town.market.closeTime + 90_000;
        w.propose(s.town.id, Outcome::No);
        w.finalize(s.town.id, Outcome::No, 0);
    }
    s.get("/v1/analytics").await;
    for _ in 0..200 {
        if s.town.chain.lock().total_locked() == 0 {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("nobody was paid");
}

/// One answer for all visitors, for a moment.
#[tokio::test]
async fn the_analytics_are_public_and_survive_a_restart() {
    let mut s = Site::new().await;
    let (a, b) = (s.town.order(0, true, true, 40, 1_000), s.town.order(1, true, false, 65, 400));
    s.place(0, &a).await;
    s.place(1, &b).await;
    let (status, before) = s.get("/v1/analytics").await;
    assert_eq!((status, &before["trading"]["volume"], &before["trading"]["matches"]), (200, &json!("4000000"), &json!(1)));
    assert_eq!(
        (&before["money"]["held"], &before["money"]["owed"], &before["settlements"]),
        (&json!("4024000"), &json!("4024000"), &json!([]))
    );
    assert_eq!(before["markets"][0]["question"], json!("Will it rain?"));
    s.town.restart().await;
    s.town.words(terms()).await;
    let s = Site::with(s.town).await;
    for _ in 0..200 {
        let (_, now) = s.get("/v1/analytics").await;
        if !now["trading"].is_null() {
            for part in ["trading", "money", "settlements"] {
                assert_eq!(now[part], before[part]);
            }
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("never read");
}

/// The website gives up after 12 seconds. A page waits once for the events, says what is not known, and an order goes through.
#[tokio::test]
async fn a_node_that_hangs_holds_up_a_page_only_once_and_no_order() {
    let mut s = Site::new().await;
    let a = s.town.order(0, true, true, 50, 400);
    s.place(0, &a).await;
    assert_eq!(s.get(&s.market()).await.1["volume"], json!("0"));
    s.town.chain.lock().logs_hang = true;
    let b = s.town.order(1, true, false, 50, 200);
    let start = Instant::now();
    let (_, answer) = s.place(1, &b).await;
    assert_eq!((&answer["order"]["state"], &answer["order"]["fills"]), (&json!("done"), &json!([])));
    assert!(start.elapsed() < Duration::from_secs(5), "{:?}", start.elapsed());
    let start = Instant::now();
    let (_, p) = s.get(&format!("/v1/wallets/{}/portfolio", b.wallet)).await;
    assert_eq!(
        (&p["complete"], &p["markets"][0]["no"], &p["markets"][0]["history"]),
        (&json!(false), &json!("2000000"), &Value::Null)
    );
    assert!(start.elapsed() < Duration::from_secs(7), "{:?}", start.elapsed());
}

/// A public page must never cost anybody an order: many visitors wait for one reading, and orders have places of their own.
#[tokio::test]
async fn many_visitors_of_the_numbers_cause_one_reading_and_block_no_order() {
    let mut s = Site::new().await;
    s.get("/v1/analytics").await;
    tokio::time::sleep(Duration::from_millis(5_100)).await;
    // From now on a part is never known, and each look at the events takes its full time.
    s.town.chain.lock().logs_hang = true;
    s.town.chain.lock().money_offline = true;
    s.town.chain.lock().money_reads = 0;
    let url = format!("{}/v1/analytics", s.url);
    let visitors: Vec<_> = (0..90).map(|_| tokio::spawn(s.http.get(&url).send())).collect();
    tokio::time::sleep(Duration::from_millis(500)).await;
    let o = s.town.order(0, true, true, 40, 300);
    let start = Instant::now();
    // What the page asks for before it can place an order, and then the order.
    let wallet = format!("/v1/wallets/{}/markets/{}", o.wallet, s.town.id);
    assert_eq!(s.get(&wallet).await.0, 200, "the wallet can be read while they wait");
    assert_eq!(s.place(0, &o).await.0, 201, "an order goes through while they wait");
    assert!(start.elapsed() < Duration::from_millis(4_500), "{:?}", start.elapsed());
    let mut answered = 0;
    for v in visitors {
        answered += u32::from(v.await.expect("ends").expect("answers").status() == 200);
    }
    // There are 64 places for readers. The rest is told to come back.
    assert!(answered >= 60, "{answered}");
    assert_eq!(s.town.chain.lock().money_reads, 1);
    // An incomplete answer is kept for a moment only.
    tokio::time::sleep(Duration::from_millis(2_100)).await;
    s.get("/v1/analytics").await;
    assert_eq!(s.town.chain.lock().money_reads, 2);
}

/// The website's server is one address for all its visitors, so a flood of bad orders uses up the orders of everybody. Taking an
/// order back must still work.
#[tokio::test]
async fn a_flood_of_orders_leaves_cancels_alone() {
    let mut s = Site::new().await;
    let o = s.town.order(0, true, true, 40, 300);
    assert_eq!(s.place(0, &o).await.0, 201);
    let mut refused = 0;
    for _ in 0..300 {
        refused += u32::from(s.post("/v1/orders", "rubbish".into()).await.0 == 429);
    }
    assert!(refused > 0, "the flood is stopped");
    let next = s.town.order(1, true, true, 41, 300);
    assert_eq!(s.place(1, &next).await, (429, json!({ "error": "too_many_requests" })));
    let hash = order_hash(&o);
    let body = json!({ "signature": s.town.sign_cancel(0, hash) }).to_string();
    let (status, answer) = s.post(&format!("/v1/orders/{hash}/cancel"), body).await;
    assert_eq!(status, 200, "{answer}");
}

/// What the owner's console asks: who sends the matches, how old the history is, and who traded in a market.
#[tokio::test]
async fn the_console_learns_the_operator_the_age_of_the_history_and_the_wallets_of_a_market() {
    let mut s = Site::new().await;
    // No request waits for the first reading after a start, so the age is not known at once.
    soon("the first reading", async || !s.get("/v1/health").await.1["historyAge"].is_null()).await;
    let (status, health) = s.get("/v1/health").await;
    assert_eq!(status, 200);
    assert_eq!((&health["chainId"], &health["exchange"]), (&json!(common::CHAIN), &json!(EXCHANGE)));
    assert_eq!(health["operator"], json!(common::OPERATOR));
    assert!(health["historyAge"].as_u64().is_some_and(|age| age < 5), "{health}");
    let id = s.town.id;
    assert_eq!(s.get(&format!("/v1/markets/{id}/traders")).await, (200, json!({ "wallets": [] })));
    for (who, yes, cents) in [(0, true, 40), (1, false, 60)] {
        let o = s.town.order(who, true, yes, cents, 300);
        assert_eq!(s.place(who, &o).await.0, 201);
    }
    let (_, body) = s.get(&format!("/v1/markets/{id}/traders")).await;
    assert_eq!(body["wallets"].as_array().map(Vec::len), Some(2), "{body}");
    assert_eq!(s.get(&format!("/v1/markets/0x{}/traders", "9".repeat(64))).await.0, 404);
}

/// Without any request in between: the winner is paid after a restart as soon as the result is final and somebody looks.
#[tokio::test]
async fn a_restart_before_the_payout_pays_the_winner() {
    let mut s = Site::new().await;
    let (a, b) = (s.town.order(0, true, true, 50, 200), s.town.order(1, true, false, 50, 200));
    s.place(0, &a).await;
    s.place(1, &b).await;
    s.town.restart().await;
    s.town.words(terms()).await;
    {
        let mut w = s.town.chain.lock();
        w.now = s.town.market.closeTime + 90_000;
        w.status.insert(s.town.id, MarketStatus::Final(Outcome::No));
    }
    let s = Site::with(s.town).await;
    for _ in 0..200 {
        let (_, p) = s.get(&format!("/v1/wallets/{}/portfolio", b.wallet)).await;
        if p["markets"][0]["history"]["paidOut"] == json!("2000000") {
            assert_eq!((&p["usdc"], &p["markets"][0]["no"]), (&json!("1000990000"), &json!("0")));
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("nobody was paid");
}

#[tokio::test]
async fn a_result_is_paid_when_somebody_looks() {
    let mut s = Site::new().await;
    let (a, b) = (s.town.order(0, true, true, 50, 200), s.town.order(1, true, false, 50, 200));
    s.place(0, &a).await;
    s.place(1, &b).await;
    {
        let mut w = s.town.chain.lock();
        w.now = s.town.market.closeTime + 90_000;
        w.status.insert(s.town.id, MarketStatus::Final(Outcome::No));
    }
    let (_, m) = s.get(&s.market()).await;
    assert_eq!((&m["status"], &m["outcome"], &m["trading"]), (&json!("final"), &json!("no"), &json!(false)));
    for _ in 0..200 {
        if s.get(&s.market()).await.1["locked"] == json!("0") {
            assert_eq!(s.town.chain.lock().usdc[&b.wallet], 1_000 * TOKEN - 1_010_000 + 2 * TOKEN);
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("nobody was paid");
}

#[tokio::test]
async fn markets_come_from_a_file_that_must_be_right() {
    let s = Site::new().await;
    let good = json!({
        "category": "crypto", "question": "Q?", "rule": "R", "ifUnclear": "U", "sourceName": "S", "sourceUrl": "https://s.example",
        "tradingEnds": START + 100, "closeTime": START + 200, "cancelTime": START + 200 + 5 * 86_400, "disputeWindow": 86_400,
        "bond": 50_000_000,
    });
    let load = async |m: Value| match seed::read(&json!({ "markets": [m] }).to_string()) {
        Ok(file) => seed::load(&s.app.service.store, file, START).await,
        Err(e) => Err(e),
    };
    assert_eq!(load(good.clone()).await, Ok(1));
    assert_eq!(s.app.service.markets_view().await.expect("answers").len(), 2);
    for (field, value) in [
        ("question", json!("two\nlines")),
        ("question", json!("")),
        ("rule", json!(" space")),
        ("category", json!("weather")),
        ("sourceUrl", json!("http://s.example")),
        ("tradingEnds", json!(START + 201)),
        ("cancelTime", json!(START + 200 + 86_400)),
        ("disputeWindow", json!(3_600)),
        ("bond", json!(1)),
        ("closeTime", json!(START + 400 * 86_400)),
        ("surprise", json!(1)),
    ] {
        let mut bad = good.clone();
        bad[field] = value;
        assert!(load(bad).await.is_err(), "{field}");
    }
    assert_eq!(s.app.service.markets_view().await.expect("answers").len(), 2);
}

/// Waits for something the worker does by itself.
async fn soon(what: &str, there: impl AsyncFn() -> bool) {
    for _ in 0..100 {
        if there().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("{what} never happened");
}

#[tokio::test]
async fn a_server_that_starts_goes_on_with_what_it_finds() {
    let mut town = Town::new().await;
    town.words(terms()).await;
    let (a, b) = (town.order(0, true, true, 50, 200), town.order(1, true, false, 50, 200));
    for (who, o) in [(0, &a), (1, &b)] {
        town.server(1).place(o.clone(), town.sign(who, o)).await.expect("accepted");
    }
    let s = Site::with(town).await;
    soon("the match", async || s.town.tokens(0).0 == 2 * TOKEN).await;
    // One that was sent and had no answer when the server stopped.
    let mut town = s.town;
    town.chain.lock().post = Post::Silent;
    let (a, b) = (town.order(0, true, true, 50, 300), town.order(1, true, false, 50, 300));
    for (who, o) in [(0, &a), (1, &b)] {
        town.server(2).place(o.clone(), town.sign(who, o)).await.expect("accepted");
    }
    town.server(2).work().await.expect("works");
    assert!(town.store.pending().await.expect("answers").is_some());
    town.chain.lock().post = Post::Mined;
    town.chain.mine();
    let s = Site::with(town).await;
    soon("the end", async || s.town.store.pending().await.expect("answers").is_none()).await;
    assert_eq!(s.town.store.order(order_hash(&b)).await.expect("answers").expect("is there").filled, 3 * TOKEN);
}

#[tokio::test]
async fn without_its_store_the_server_accepts_and_sends_nothing_and_then_goes_on_by_itself() {
    let mut town = Town::new().await;
    town.words(terms()).await;
    let off = Arc::new(AtomicBool::new(true));
    let mut settings = Settings::new(common::CHAIN, EXCHANGE, common::FIRST);
    (settings.looks, settings.pause) = (2, Duration::from_millis(1));
    let store = Moody(town.store.clone(), Arc::clone(&off), Arc::default());
    let app = App::start(Service::new(store, town.chain.clone(), settings, 1), Address::ZERO);
    let (a, b, c) = (town.order(0, true, true, 50, 200), town.order(1, true, false, 50, 200), town.order(2, true, true, 40, 300));
    for (who, o) in [(0, &a), (1, &b)] {
        town.server(2).place(o.clone(), town.sign(who, o)).await.expect("accepted");
    }
    assert!(matches!(app.service.place(c.clone(), town.sign(2, &c)).await, Err(Reject::Store(_))));
    let h = order_hash(&a);
    assert!(matches!(app.service.cancel(h, &town.sign_cancel(0, h)).await, Err(WorkError::Store(_))));
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(town.chain.lock().sends, 0);
    assert!(town.store.order(order_hash(&c)).await.expect("answers").is_none());
    off.store(false, Ordering::Relaxed);
    soon("the match", async || town.tokens(0).0 == 2 * TOKEN).await;
    assert_eq!(town.chain.lock().sends, 1);
}

#[tokio::test]
async fn while_arc_says_nothing_the_list_of_a_moment_ago_is_shown() {
    let s = Site::new().await;
    let before = s.get("/v1/markets").await;
    assert_eq!(before.0, 200);
    s.town.chain.lock().offline = true;
    // The list is good for two seconds in any case.
    tokio::time::sleep(std::time::Duration::from_millis(2_200)).await;
    assert_eq!(s.get("/v1/markets").await, before);
    // One that just started has none, and says so instead of showing an empty list.
    let fresh = App::start(s.town.server(7), Address::ZERO);
    assert!(fresh.service.markets_view().await.is_err());
}
