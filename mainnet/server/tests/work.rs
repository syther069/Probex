//! `POST /v1/work`: the request that stays open until nothing waits any more.

mod common;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use alloy::primitives::Address;
use alloy::transports::http::reqwest::Client;
use common::stores::AnyStore;
use common::{CHAIN, EXCHANGE, FIRST, Fake, Post, START, TOKEN, Town};
use probex_server::api::App;
use probex_server::chain::{MarketStatus, Outcome};
use probex_server::{Secret, Service, Settings, Step, Store};
use serde_json::{Value, json};
use tokio::sync::oneshot;

struct Door {
    app: Arc<App<AnyStore, Fake>>,
    url: String,
    http: Client,
    tell: Option<oneshot::Sender<()>>,
}

impl Door {
    async fn new(t: &Town, me: u32, within: Duration) -> Self {
        Self::with(t, me, within, None).await
    }
    async fn with(t: &Town, me: u32, within: Duration, secret: Option<Secret>) -> Self {
        let mut settings = Settings::new(CHAIN, EXCHANGE, FIRST);
        (settings.looks, settings.pause, settings.work_within) = (2, Duration::from_millis(1), within);
        settings.between_ranges = Duration::ZERO;
        let app = App::start_for(Service::new(t.store.clone(), t.chain.clone(), settings, me), Address::ZERO, secret);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a free port");
        let url = format!("http://{}", listener.local_addr().expect("has one") as SocketAddr);
        let (tell, told) = oneshot::channel::<()>();
        let served = Arc::clone(&app);
        tokio::spawn(async move { served.serve(listener, async { told.await.unwrap_or(()) }).await });
        Self { app, url, http: Client::new(), tell: Some(tell) }
    }
    /// The answer and how long it took.
    async fn work(&self) -> (Value, Duration) {
        let since = Instant::now();
        let r = self.http.post(format!("{}/v1/work", self.url)).send().await.expect("answers");
        assert_eq!(r.status().as_u16(), 200);
        (serde_json::from_str(&r.text().await.expect("text")).expect("JSON"), since.elapsed())
    }
}

const LONG: Duration = Duration::from_secs(30);

fn done() -> Value {
    json!({ "state": "done" })
}
fn waiting() -> Value {
    json!({ "state": "waiting" })
}

/// Two orders that match, stored by another server that did nothing with them.
async fn pair(t: &mut Town) {
    for (who, yes) in [(0, true), (1, false)] {
        let o = t.order(who, true, yes, 50, 200);
        t.server(9).place(o.clone(), t.sign(who, &o)).await.expect("accepted");
    }
}

#[tokio::test]
async fn it_answers_when_the_match_is_done_and_read_and_not_before() {
    let mut t = Town::new().await;
    let d = Door::new(&t, 1, LONG).await;
    assert_eq!(d.work().await.0, done());
    t.chain.lock().post = Post::Silent;
    pair(&mut t).await;
    let chain = t.chain.clone();
    let mined = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1_500)).await;
        chain.lock().post = Post::Mined;
        chain.mine();
    });
    let (answer, took) = d.work().await;
    assert_eq!(answer, done());
    assert!(took >= Duration::from_millis(1_400) && mined.is_finished(), "{took:?}");
    assert_eq!((t.tokens(0), t.store.pending().await), ((2 * TOKEN, 0), Ok(None)));
    assert_eq!(t.store.market_events(t.id).await.expect("answers").len(), 1, "its event is read too");
}

#[tokio::test]
async fn it_says_waiting_when_the_time_is_up_and_the_next_one_goes_on() {
    let mut t = Town::new().await;
    pair(&mut t).await;
    t.chain.lock().post = Post::Silent;
    let d = Door::new(&t, 1, Duration::from_secs(1)).await;
    let (answer, took) = d.work().await;
    assert_eq!(answer, waiting());
    assert!((Duration::from_secs(1)..Duration::from_secs(10)).contains(&took), "{took:?}");
    assert!(t.store.pending().await.expect("answers").expect("is there").released);
    t.chain.lock().post = Post::Mined;
    t.chain.mine();
    let d = Door::new(&t, 2, LONG).await;
    assert_eq!(d.work().await.0, done());
    assert_eq!(t.chain.lock().mined.len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn many_at_once_on_two_servers_do_everything_once() {
    let mut t = Town::new().await;
    for _ in 0..3 {
        pair(&mut t).await;
    }
    let doors = [Door::new(&t, 1, LONG).await, Door::new(&t, 2, LONG).await];
    let calls = [&doors[0], &doors[1], &doors[0], &doors[1], &doors[0]].map(|d| d.work());
    let answers = {
        let [a, b, c, d, e] = calls;
        tokio::join!(a, b, c, d, e)
    };
    for (answer, _) in [answers.0, answers.1, answers.2, answers.3, answers.4] {
        assert_eq!(answer, done());
    }
    assert_eq!(t.tokens(0), (6 * TOKEN, 0));
    let w = t.chain.lock();
    assert!(w.mined.len() == 3 && w.mined.iter().all(|m| m.1), "{}", w.mined.len());
}

/// The store was lost, so only the events know who is owed something.
#[tokio::test]
async fn it_reads_the_events_and_then_pays_the_winners() {
    let mut t = Town::new().await;
    pair(&mut t).await;
    t.server(9).work().await.expect("works");
    {
        let mut w = t.chain.lock();
        w.now = START + 100_000;
        w.finalize(t.id, Outcome::Yes, 0);
    }
    t.restart().await;
    let d = Door::new(&t, 1, LONG).await;
    assert_eq!(d.work().await.0, done());
    let has = t.tokens(0);
    assert_eq!((t.chain.lock().total_locked(), has), (0, (0, 0)));
    assert_eq!(t.chain.lock().status[&t.id], MarketStatus::Final(Outcome::Yes));
}

#[tokio::test]
async fn it_waits_for_the_turn_of_another_server_and_does_not_wait_for_somebody_to_repair_something() {
    let mut t = Town::new().await;
    let d = Door::new(&t, 1, LONG).await;
    d.work().await;
    assert_eq!(t.store.take_turn(77, Duration::from_millis(1_500)).await, Ok(true));
    pair(&mut t).await;
    let (answer, took) = d.work().await;
    assert_eq!((answer, t.tokens(0)), (done(), (2 * TOKEN, 0)));
    assert!(took >= Duration::from_secs(1), "{took:?}");
    // The operator has no role any more. No time helps against that.
    t.chain.lock().role_gone = true;
    pair(&mut t).await;
    let (answer, took) = d.work().await;
    assert_eq!(answer, waiting());
    assert!(took < Duration::from_secs(12), "{took:?}, and it would wait for 30 seconds");
    // Arc is away for a moment: that is worth waiting for.
    t.chain.lock().role_gone = false;
    t.chain.lock().offline = true;
    let chain = t.chain.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(1)).await;
        chain.lock().offline = false;
    });
    assert_eq!(d.work().await.0, done());
    assert_eq!(t.tokens(0), (4 * TOKEN, 0));
}

#[tokio::test]
async fn it_ends_at_once_with_the_program_and_needs_the_secret() {
    let mut t = Town::new().await;
    pair(&mut t).await;
    t.chain.lock().post = Post::Silent;
    let mut d = Door::new(&t, 1, LONG).await;
    let tell = d.tell.take().expect("once");
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(500)).await;
        tell.send(()).expect("it listens");
    });
    let (answer, took) = d.work().await;
    assert_eq!(answer, waiting());
    assert!(took < Duration::from_secs(12), "{took:?}, and it would wait for 30 seconds");

    let d = Door::with(&t, 2, LONG, Secret::read("a-test-secret-of-36-characters-12345")).await;
    let r = d.http.post(format!("{}/v1/work", d.url)).send().await.expect("answers");
    assert_eq!(r.status().as_u16(), 401);
}

/// Many that stay open take no place of an order and count for no order.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn open_ones_never_stand_in_the_way_of_an_order() {
    let mut t = Town::new().await;
    pair(&mut t).await;
    t.chain.lock().post = Post::Silent;
    let d = Arc::new(Door::new(&t, 1, Duration::from_secs(4)).await);
    let open: Vec<_> = (0..70)
        .map(|_| {
            let (http, url) = (d.http.clone(), d.url.clone());
            tokio::spawn(async move { http.post(format!("{url}/v1/work")).send().await.expect("answers").status().as_u16() })
        })
        .collect();
    tokio::time::sleep(Duration::from_millis(500)).await;
    let o = t.order(2, true, true, 20, 600);
    let cancel = |h: alloy::primitives::B256, s: alloy::primitives::Bytes| {
        d.http.post(format!("{}/v1/orders/{h}/cancel", d.url)).body(json!({ "signature": s }).to_string()).send()
    };
    d.app.service.place(o.clone(), t.sign(2, &o)).await.expect("accepted");
    let h = probex_core::order_hash(&o);
    for _ in 0..250 {
        assert_eq!(cancel(h, t.sign_cancel(2, h)).await.expect("answers").status().as_u16(), 200);
    }
    let mut answers = Vec::new();
    for one in open {
        answers.push(one.await.expect("ends"));
    }
    // There are 64 places. On a busy computer a late one may find a place that is free again.
    let served = answers.iter().filter(|a| **a == 200).count();
    let refused = answers.iter().filter(|a| **a == 503).count();
    assert!(served >= 64 && refused > 0 && served + refused == 70, "{served} {refused}");
    assert!(matches!(t.server(3).work().await.expect("works")[..], [Step::Waiting(_)]), "still one transaction");
}
