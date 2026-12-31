//! A server that is told to end.

mod common;

use std::sync::Arc;
use std::time::{Duration, Instant};

use alloy::primitives::Address;
use alloy::transports::http::reqwest::Client;
use common::stores::AnyStore;
use common::{Fake, Post, TOKEN, Town};
use probex_core::{Order, order_hash};
use probex_server::api::{App, Ended};
use probex_server::{Service, Step, Store};
use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

struct Running {
    address: String,
    tell: Option<oneshot::Sender<()>>,
    end: JoinHandle<std::io::Result<Ended>>,
}

impl Running {
    async fn new(t: &Town) -> Self {
        Self::with(t.server(1)).await
    }

    async fn with(service: Service<AnyStore, Fake>) -> Self {
        let app: Arc<App<AnyStore, Fake>> = App::start(service, Address::ZERO);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a free port");
        let address = listener.local_addr().expect("has one").to_string();
        let (tell, told) = oneshot::channel::<()>();
        let end = tokio::spawn(async move { app.serve(listener, async { told.await.unwrap_or(()) }).await });
        Self { address, tell: Some(tell), end }
    }

    fn tell(&mut self) {
        self.tell.take().expect("once").send(()).expect("it listens");
    }

    async fn ended(self) -> Ended {
        self.end.await.expect("no panic").expect("no error")
    }
}

/// Two orders that match, stored by another server that did nothing with them.
async fn pair(t: &mut Town) -> [Order; 2] {
    let both = [t.order(0, true, true, 50, 200), t.order(1, true, false, 50, 200)];
    for (who, o) in both.iter().enumerate() {
        t.server(9).place(o.clone(), t.sign(who, o)).await.expect("accepted");
    }
    both
}

/// The next server gets it at once, and does not wait until it runs out.
async fn turn_is_free(t: &Town) {
    assert_eq!(t.store.take_turn(99, Duration::from_secs(30)).await, Ok(true));
    t.store.end_turn(99).await.expect("ends");
}

#[tokio::test]
async fn an_idle_server_ends_at_once_and_answers_nobody_any_more() {
    let t = Town::new().await;
    let mut s = Running::new(&t).await;
    let health = format!("http://{}/v1/health", s.address);
    // This client keeps its connection open, as our site does.
    let http = Client::new();
    assert!(http.get(&health).send().await.expect("answers").text().await.is_ok());
    let since = Instant::now();
    s.tell();
    assert_eq!(s.ended().await, Ended::Clean);
    assert!(since.elapsed() < Duration::from_secs(3), "{:?}", since.elapsed());
    assert!(http.get(&health).send().await.is_err());
    turn_is_free(&t).await;
}

#[tokio::test]
async fn it_begins_no_match_but_finishes_the_one_it_began() {
    let mut t = Town::new().await;
    pair(&mut t).await;
    let s = t.server(1);
    s.stop();
    assert_eq!(s.work().await, Ok(vec![Step::Nothing]));
    assert_eq!(t.store.pending().await, Ok(None));
    assert_eq!(t.chain.lock().sends, 0);

    t.chain.lock().post = Post::Silent;
    assert!(matches!(t.server(2).work().await.expect("works")[..], [Step::Waiting(_)]));
    pair(&mut t).await;
    t.chain.lock().post = Post::Mined;
    t.chain.mine();
    assert!(matches!(s.work().await.expect("works")[..], [Step::Done(_), Step::Nothing]));
    assert_eq!(t.store.pending().await, Ok(None));
    assert_eq!(t.chain.lock().mined.len(), 1);
    turn_is_free(&t).await;
    // The second pair is for the next server.
    assert!(matches!(t.server(3).work().await.expect("works")[..], [Step::Done(_), Step::Nothing]));
}

#[tokio::test]
async fn a_transaction_without_an_answer_is_left_with_its_note_and_happens_once() {
    let mut t = Town::new().await;
    let [_, b] = pair(&mut t).await;
    t.chain.lock().post = Post::Silent;
    let mut s = Running::new(&t).await;
    while t.chain.lock().sends == 0 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    s.tell();
    assert_eq!(s.ended().await, Ended::UnderWay);
    assert!(t.store.pending().await.expect("answers").expect("is there").released);
    turn_is_free(&t).await;
    t.chain.lock().post = Post::Mined;
    t.chain.mine();
    assert!(matches!(t.server(2).work().await.expect("works")[..], [Step::Done(_), Step::Nothing]));
    assert_eq!(t.chain.lock().mined.len(), 1);
    assert_eq!(t.store.order(order_hash(&b)).await.expect("answers").expect("is there").filled, 2 * TOKEN);
}

#[tokio::test]
async fn an_order_that_arrives_in_the_last_moment_is_answered_and_kept() {
    let mut t = Town::new().await;
    let a = t.order(0, true, true, 50, 200);
    t.server(9).place(a.clone(), t.sign(0, &a)).await.expect("accepted");
    t.chain.lock().post = Post::Silent;
    let mut s = Running::new(&t).await;
    // The usual answer waits 8 seconds for the match.
    let o = t.order(1, true, false, 50, 200);
    let body = json!({ "order": {
        "wallet": o.wallet, "marketId": o.marketId, "buy": o.buy, "yes": o.yes, "priceCents": o.priceCents,
        "amount": o.amount.to_string(), "maxFeeBps": o.maxFeeBps, "expiry": o.expiry, "epoch": o.epoch.to_string(),
        "salt": o.salt.to_string(),
    }, "signature": t.sign(1, &o) });
    // The worker has the turn of somebody else in front of it, so the answer cannot come before the end is asked for.
    while !t.store.take_turn(77, Duration::from_secs(30)).await.expect("answers") {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let to = format!("http://{}/v1/orders", s.address);
    let answer = tokio::spawn(async move {
        let r = Client::new().post(to).body(body.to_string()).send().await.expect("answers");
        (r.status().as_u16(), serde_json::from_str::<Value>(&r.text().await.expect("text")).expect("JSON"))
    });
    while t.store.order(order_hash(&o)).await.expect("answers").is_none() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let since = Instant::now();
    s.tell();
    let (status, body) = answer.await.expect("ends");
    assert_eq!((status, &body["order"]["state"]), (201, &json!("waiting")));
    assert_eq!(s.ended().await, Ended::Clean);
    assert!(since.elapsed() < Duration::from_secs(5), "{:?}", since.elapsed());
}

#[tokio::test]
async fn a_visitor_who_never_ends_a_request_does_not_hold_it_up() {
    let t = Town::new().await;
    let mut s = Running::new(&t).await;
    let mut visitor = tokio::net::TcpStream::connect(&s.address).await.expect("connects");
    visitor.write_all(b"POST /v1/orders HTTP/1.1\r\nhost: x\r\ncontent-length: 1000\r\n\r\n{").await.expect("sends");
    tokio::time::sleep(Duration::from_millis(200)).await;
    let since = Instant::now();
    s.tell();
    assert_eq!(s.ended().await, Ended::Clean);
    assert!(since.elapsed() < Duration::from_secs(13), "{:?}", since.elapsed());
    drop(visitor);
}

/// A round that takes a minute, because Arc does not answer. The host would kill the program after 30 seconds.
#[tokio::test]
async fn it_ends_within_25_seconds_whatever_happens() {
    let mut t = Town::new().await;
    pair(&mut t).await;
    t.chain.lock().post = Post::Silent;
    let mut settings = *t.server(1).settings();
    (settings.looks, settings.pause) = (600, Duration::from_millis(100));
    let mut s = Running::with(Service::new(t.store.clone(), t.chain.clone(), settings, 1)).await;
    while t.chain.lock().sends == 0 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let since = Instant::now();
    s.tell();
    assert_eq!(s.ended().await, Ended::Unknown);
    assert!(since.elapsed() < Duration::from_secs(25), "{:?}", since.elapsed());
    assert!(t.store.pending().await.expect("answers").expect("is there").released);
}
