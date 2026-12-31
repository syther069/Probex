//! The private trial: only listed wallets trade, and only our site gets an answer.

mod common;

use std::net::SocketAddr;

use alloy::primitives::Address;
use alloy::transports::http::reqwest::Client;
use common::{Post, START, TOKEN, Town};
use probex_core::{Order, order_hash};
use probex_server::api::App;
use probex_server::chain::{MarketStatus, Outcome};
use probex_server::{CancelAnswer, Placed, Reject, Secret, Step, Store, Wallets};
use serde_json::{Value, json};

const SECRET: &str = "a-test-secret-of-36-characters-12345";

/// The first `n` of the four wallets of the town.
fn list(t: &Town, n: usize) -> Wallets {
    Wallets::Only(t.users[..n].iter().map(|u| u.address()).collect())
}

fn body(t: &Town, who: usize, o: &Order) -> Value {
    json!({ "order": {
        "wallet": o.wallet.to_string().to_uppercase().replace("0X", "0x"), "marketId": o.marketId, "buy": o.buy, "yes": o.yes,
        "priceCents": o.priceCents, "amount": o.amount.to_string(), "maxFeeBps": o.maxFeeBps, "expiry": o.expiry,
        "epoch": o.epoch.to_string(), "salt": o.salt.to_string(),
    }, "signature": t.sign(who, o) })
}

#[tokio::test]
async fn a_wallet_that_is_not_listed_places_nothing_and_nobody_is_asked_about_it() {
    let mut t = Town::new().await;
    let s = t.server(1).only_for(list(&t, 1));
    let (ann, ben) = (t.order(0, true, true, 50, 200), t.order(1, true, false, 50, 200));
    // Arc is away and the signature is wrong, and still the first answer is the one about the list.
    t.chain.lock().offline = true;
    assert_eq!(s.place(ben.clone(), vec![1; 65].into()).await, Err(Reject::NotInvited));
    assert!(matches!(s.place(ann.clone(), t.sign(0, &ann)).await, Err(Reject::Arc(_))));
    t.chain.lock().offline = false;
    assert_eq!(s.place(ben.clone(), t.sign(1, &ben)).await, Err(Reject::NotInvited));
    assert!(t.store.order(order_hash(&ben)).await.expect("answers").is_none());
    assert_eq!(t.store.wallet_version(ben.wallet).await, Ok(0));
    assert_eq!(s.place(ann.clone(), t.sign(0, &ann)).await, Ok(Placed::Accepted(order_hash(&ann))));
}

#[tokio::test]
async fn an_order_of_a_wallet_that_was_taken_off_the_list_waits_and_meets_nobody() {
    for gone_is_newer in [false, true] {
        let mut t = Town::new().await;
        let before = t.server(1).only_for(list(&t, 2));
        // Ann stays on the list and Ben does not. Once his order is the older one, once the newer one.
        let (ann, ben) = (t.order(0, true, true, 50, 200), t.order(1, true, false, 50, 200));
        let mut both = [(0, &ann), (1, &ben)];
        if !gone_is_newer {
            both.reverse();
        }
        for (who, o) in both {
            before.place(o.clone(), t.sign(who, o)).await.expect("accepted");
        }
        let after = t.server(2).only_for(list(&t, 1));
        assert_eq!(after.work().await, Ok(vec![Step::Nothing]));
        assert_eq!(t.chain.lock().sends, 0);
        for o in [&ann, &ben] {
            let r = t.store.order(order_hash(o)).await.expect("answers").expect("is there");
            assert_eq!((r.filled, r.closed), (0, None), "it is left out, not closed");
        }
        // The others go on around it, and his price is not shown to them.
        t.words(words()).await;
        let view = after.market_view(t.id).await.expect("answers").expect("is there");
        assert_eq!((view.book.bids.len(), view.book.asks.len()), (1, 0));
        // He can still take it back.
        let h = order_hash(&ben);
        assert_eq!(after.cancel(h, &t.sign_cancel(1, h)).await, Ok(CancelAnswer::Cancelled));
        // On the list again, everything is as before.
        let cem = t.order(1, true, false, 50, 200);
        before.place(cem.clone(), t.sign(1, &cem)).await.expect("accepted");
        assert!(matches!(before.work().await.expect("works")[..], [Step::Done(_), Step::Nothing]));
    }
}

#[tokio::test]
async fn whoever_is_taken_off_the_list_keeps_the_tokens_and_is_paid() {
    let mut t = Town::new().await;
    for (who, yes) in [(0, true), (1, false)] {
        let o = t.order(who, true, yes, 50, 200);
        t.server(1).place(o.clone(), t.sign(who, &o)).await.expect("accepted");
    }
    t.server(1).work().await.expect("works");
    let nobody = t.server(2).only_for(Wallets::Only([Address::repeat_byte(9)].into()));
    {
        let mut w = t.chain.lock();
        w.now = START + 100_000;
        w.status.insert(t.id, MarketStatus::Final(Outcome::No));
    }
    let before = t.chain.lock().usdc[&t.users[1].address()];
    nobody.work().await.expect("pays");
    assert_eq!(t.chain.lock().usdc[&t.users[1].address()], before + 2 * TOKEN);
    assert_eq!(nobody.wallet_view(t.users[1].address(), t.id).await.expect("answers").no, "0");
}

/// A match that was written down as sent may be mined at any moment, so it is brought to its end.
#[tokio::test]
async fn a_match_that_was_sent_before_the_list_got_shorter_is_finished() {
    let mut t = Town::new().await;
    for (who, yes) in [(0, true), (1, false)] {
        let o = t.order(who, true, yes, 50, 200);
        t.server(1).place(o.clone(), t.sign(who, &o)).await.expect("accepted");
    }
    t.chain.lock().post = Post::Silent;
    assert!(matches!(t.server(1).work().await.expect("works")[..], [Step::Waiting(_)]));
    t.chain.lock().post = Post::Mined;
    t.chain.mine();
    let after = t.server(2).only_for(list(&t, 1));
    assert!(matches!(after.work().await.expect("works")[..], [Step::Done(_), Step::Nothing]));
}

fn words() -> probex_core::Terms {
    probex_core::Terms {
        category: "sports".into(),
        question: "Does A win?".into(),
        rule: "YES if A wins.".into(),
        if_unclear: "It is cancelled.".into(),
        source_name: "The league".into(),
        source_url: "https://league.example/a".into(),
    }
}

struct Door {
    url: String,
    http: Client,
}

impl Door {
    async fn new(t: &Town, secret: Option<&str>, wallets: Wallets) -> Self {
        let secret = secret.map(|text| Secret::read(text).expect("good"));
        let app = App::start_for(t.server(1).only_for(wallets), Address::ZERO, secret);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a free port");
        let url = format!("http://{}", listener.local_addr().expect("has one"));
        let service = app.router().into_make_service_with_connect_info::<SocketAddr>();
        tokio::spawn(async move { axum::serve(listener, service).await });
        Self { url, http: Client::new() }
    }

    /// `show` is the whole header.
    async fn ask(&self, path: &str, body: Option<&Value>, show: Option<&str>) -> (u16, Value) {
        let to = format!("{}{path}", self.url);
        let mut request = body.map_or_else(|| self.http.get(&to), |b| self.http.post(&to).body(b.to_string()));
        if let Some(show) = show {
            request = request.header("authorization", show);
        }
        let r = request.send().await.expect("answers");
        let (status, text) = (r.status().as_u16(), r.text().await.expect("text"));
        assert!(!text.contains(SECRET) && !text.contains("test-secret"), "{text}");
        (status, serde_json::from_str(&text).expect("always JSON"))
    }
}

#[tokio::test]
async fn without_the_secret_of_our_site_there_is_no_answer_and_nothing_is_used_up() {
    let mut t = Town::new().await;
    let door = Door::new(&t, Some(SECRET), Wallets::Everyone).await;
    let right = format!("Bearer {SECRET}");
    let no = (401, json!({ "error": "unauthorized" }));
    let o = t.order(0, true, true, 50, 200);
    let order = body(&t, 0, &o);
    let wrong = [
        None,
        Some(SECRET.to_owned()),
        Some("Bearer ".to_owned()),
        Some(format!("Bearer {}", &SECRET[..35])),
        Some(format!("Bearer {SECRET}x")),
        Some(format!("Basic {SECRET}")),
    ];
    for show in &wrong {
        for path in ["/v1/health", "/v1/rules", "/v1/markets", "/v1/analytics", "/nothing", "/"] {
            assert_eq!(door.ask(path, None, show.as_deref()).await, no, "{path} {show:?}");
        }
        for path in ["/v1/orders", "/v1/markets", "/v1/rules", "/v1/orders/0x12/cancel"] {
            assert_eq!(door.ask(path, Some(&order), show.as_deref()).await, no, "{path} {show:?}");
        }
    }
    assert!(t.store.order(order_hash(&o)).await.expect("answers").is_none());
    // A stranger with the same address as our site asks more often than our site may.
    for _ in 0..320 {
        assert_eq!(door.ask("/v1/orders", Some(&order), None).await.0, 401);
    }
    assert_eq!(door.ask("/v1/orders", Some(&order), Some(&right)).await.0, 201);
    assert_eq!(door.ask("/v1/health", None, Some(&right)).await.0, 200);
    assert_eq!(door.ask("/nothing", None, Some(&right)).await.0, 404);
}

#[tokio::test]
async fn the_site_learns_who_may_trade() {
    let mut t = Town::new().await;
    let door = Door::new(&t, None, list(&t, 1)).await;
    assert_eq!(door.ask("/v1/health", None, None).await.1["tradingWallets"], json!(1));
    let (ann, ben) = (t.order(0, true, true, 50, 200), t.order(1, true, false, 50, 200));
    // The address in the request is written in large letters.
    assert_eq!(door.ask("/v1/orders", Some(&body(&t, 0, &ann)), None).await.0, 201);
    let refused = (403, json!({ "error": "not_invited" }));
    assert_eq!(door.ask("/v1/orders", Some(&body(&t, 1, &ben)), None).await, refused);
    let open = Door::new(&t, None, Wallets::Everyone).await;
    assert_eq!(open.ask("/v1/health", None, None).await.1["tradingWallets"], Value::Null);
}
