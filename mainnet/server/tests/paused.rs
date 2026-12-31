//! A server that stood still while its own clock did too. The clock of the store went on, and that is all it can see.

mod common;

use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use alloy::primitives::Address;
use alloy::transports::http::reqwest::Client;
use common::stores::{AnyStore, Life, Moody, Mortal};
use common::{CHAIN, EXCHANGE, FIRST, Fake, Post, TOKEN, Town};
use probex_core::{Terms, order_hash};
use probex_server::api::App;
use probex_server::clock::Clock;
use probex_server::{Closed, Service, Settings, Step, Store};
use serde_json::{Value, json};

const HOUR: u64 = 3_600;

struct Site {
    url: String,
    http: Client,
    off: Arc<AtomicBool>,
    ahead: Arc<AtomicU64>,
}

impl Site {
    async fn new(t: &Town) -> Self {
        Self::slow(t, Duration::ZERO).await
    }

    /// One that waits between two questions about events.
    async fn slow(t: &Town, between_ranges: Duration) -> Self {
        Self::with(t, false, (2, Duration::from_millis(1)), between_ranges).await
    }

    async fn with(t: &Town, paused_when_idle: bool, looks: (u32, Duration), between_ranges: Duration) -> Self {
        let (off, ahead) = (Arc::<AtomicBool>::default(), Arc::<AtomicU64>::default());
        let store = Moody(t.store.clone(), Arc::clone(&off), Arc::clone(&ahead));
        let mut settings = Settings { paused_when_idle, ..Settings::new(CHAIN, EXCHANGE, FIRST) };
        (settings.looks, settings.pause, settings.between_ranges) = (looks.0, looks.1, between_ranges);
        let app: Arc<App<Moody, Fake>> = App::start(Service::new(store, t.chain.clone(), settings, 1), Address::ZERO);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a free port");
        let url = format!("http://{}", listener.local_addr().expect("has one"));
        let service = app.router().into_make_service_with_connect_info::<SocketAddr>();
        tokio::spawn(async move { axum::serve(listener, service).await });
        Self { url, http: Client::new(), off, ahead }
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        let r = self.http.get(format!("{}/v1/{path}", self.url)).send().await.expect("answers");
        (r.status().as_u16(), serde_json::from_str(&r.text().await.expect("text")).expect("JSON"))
    }

    /// The volume of the only market, by the list.
    async fn volume(&self) -> Value {
        self.get("markets").await.1["markets"][0]["volume"].clone()
    }

    /// The host pauses it for an hour.
    fn pause(&self) {
        self.ahead.fetch_add(HOUR, Ordering::Relaxed);
    }
}

async fn town() -> Town {
    let t = Town::new().await;
    t.words(Terms {
        category: "sports".into(),
        question: "Does A win?".into(),
        rule: "YES if A wins.".into(),
        if_unclear: "It is cancelled.".into(),
        source_name: "The league".into(),
        source_url: "https://league.example/a".into(),
    })
    .await;
    t
}

/// Another server places and matches two orders. 2 USDC of volume.
async fn trade(t: &mut Town) {
    for (who, yes) in [(0, true), (1, false)] {
        let o = t.order(who, true, yes, 50, 200);
        t.server(9).place(o.clone(), t.sign(who, &o)).await.expect("accepted");
    }
    let steps = t.server(9).work().await.expect("works");
    assert!(steps.iter().any(|s| matches!(s, Step::Done(_))), "{steps:?}");
}

async fn known(s: &Site) {
    for _ in 0..200 {
        if s.volume().await != Value::Null {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the history is never known");
}

#[tokio::test]
async fn what_was_kept_before_the_pause_is_not_shown_after_it() {
    let mut t = town().await;
    trade(&mut t).await;
    let s = Site::new(&t).await;
    known(&s).await;
    assert_eq!(s.volume().await, json!("2000000"));
    let numbers = s.get("analytics").await.1;
    assert_eq!(numbers["trading"]["volume"], json!("2000000"));
    trade(&mut t).await;
    // At once. By its own clock the server has a list that is some milliseconds old.
    s.pause();
    assert_eq!(s.volume().await, json!("4000000"));
    assert_eq!(s.get("analytics").await.1["trading"]["volume"], json!("4000000"));
    assert_eq!(t.chain.pauses.load(Ordering::Relaxed), 1, "Arc's connections are made new, once");
}

#[tokio::test]
async fn an_old_history_is_not_known_when_arc_cannot_be_read_after_the_pause() {
    let mut t = town().await;
    trade(&mut t).await;
    let s = Site::new(&t).await;
    known(&s).await;
    t.chain.lock().log_reads = Some(0);
    assert_eq!(s.volume().await, json!("2000000"), "it was read a moment ago");
    s.pause();
    assert_eq!(s.volume().await, Value::Null);
    assert!(s.get("health").await.1["historyAge"].as_u64().is_some_and(|age| age >= HOUR));
    t.chain.lock().log_reads = None;
    known(&s).await;
}

/// The answer it waited for when it was paused never comes.
#[tokio::test]
async fn a_reading_that_was_cut_by_the_pause_begins_again() {
    let mut t = town().await;
    trade(&mut t).await;
    let s = Site::new(&t).await;
    known(&s).await;
    t.chain.lock().logs_hang = true;
    tokio::time::sleep(Duration::from_millis(2_100)).await;
    s.volume().await;
    t.chain.lock().logs_hang = false;
    s.pause();
    let since = Instant::now();
    known(&s).await;
    assert!(since.elapsed() < Duration::from_secs(3), "{:?}", since.elapsed());
}

#[tokio::test]
async fn the_requests_from_before_the_pause_count_no_more() {
    let t = town().await;
    let s = Site::new(&t).await;
    let ask = async || s.http.post(format!("{}/v1/orders", s.url)).body("{").send().await.expect("answers").status().as_u16();
    for _ in 0..300 {
        assert_eq!(ask().await, 400);
    }
    assert_eq!(ask().await, 429);
    s.pause();
    assert_eq!(ask().await, 400);
}

/// The usual start on a host that ends quiet programs: the store has the history up to some hours ago.
#[tokio::test]
async fn the_first_page_after_a_start_waits_for_a_short_reading() {
    let mut t = town().await;
    trade(&mut t).await;
    t.server(9).read_history().await.expect("reads");
    trade(&mut t).await;
    t.chain.lock().height += 35_000;
    let s = Site::slow(&t, Duration::from_millis(300)).await;
    let since = Instant::now();
    assert_eq!(s.volume().await, json!("4000000"), "at the first try");
    assert!((Duration::from_millis(900)..Duration::from_secs(4)).contains(&since.elapsed()), "{:?}", since.elapsed());
    // The same after a long pause.
    trade(&mut t).await;
    t.chain.lock().height += 35_000;
    s.pause();
    assert_eq!(s.volume().await, json!("6000000"));
}

#[tokio::test]
async fn nobody_waits_for_a_long_reading_or_for_one_that_hangs_twice() {
    let mut t = town().await;
    trade(&mut t).await;
    t.chain.lock().height += 300_000;
    let s = Site::slow(&t, Duration::from_millis(100)).await;
    // Less than the 6 seconds it waits for a short one, also on a busy computer.
    let since = Instant::now();
    assert_eq!(s.volume().await, Value::Null);
    assert!(since.elapsed() < Duration::from_secs(4), "{:?}", since.elapsed());
    known(&s).await;

    // A start with a node that never answers about events: the first page waits a little, the next ones do not.
    t.chain.lock().logs_hang = true;
    let s = Site::new(&t).await;
    let since = Instant::now();
    assert_eq!(s.volume().await, Value::Null);
    assert!(since.elapsed() < Duration::from_secs(9), "{:?}", since.elapsed());
    let since = Instant::now();
    assert_eq!(s.volume().await, Value::Null);
    assert!(since.elapsed() < Duration::from_secs(4), "{:?}", since.elapsed());
}

/// Without the time of the store nothing that is kept is used, and nothing breaks.
#[tokio::test]
async fn without_the_time_everything_counts_as_old() {
    let mut t = town().await;
    trade(&mut t).await;
    let s = Site::new(&t).await;
    known(&s).await;
    s.off.store(true, Ordering::Relaxed);
    assert_eq!(s.get("markets").await, (503, json!({ "error": "store_unavailable" })));
    assert_eq!(s.get("health").await.1["historyAge"], Value::Null);
    s.off.store(false, Ordering::Relaxed);
    known(&s).await;
    assert!(t.chain.pauses.load(Ordering::Relaxed) >= 1, "nobody knows how long that was");
}

/// On a host that pauses programs, the last answer waits for a round of the worker, so the turn is not kept meanwhile. A program
/// that always runs does not wait.
#[tokio::test]
async fn the_last_answer_waits_until_the_turn_is_given_back() {
    for paused_when_idle in [true, false] {
        let mut t = town().await;
        for (who, yes) in [(0, true), (1, false)] {
            let o = t.order(who, true, yes, 50, 200);
            t.server(9).place(o.clone(), t.sign(who, &o)).await.expect("accepted");
        }
        // The first round after the start sends a match and looks for its result for a while.
        t.chain.lock().post = Post::Silent;
        let s = Site::with(&t, paused_when_idle, (8, Duration::from_millis(100)), Duration::ZERO).await;
        while t.chain.lock().sends == 0 {
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
        s.get("health").await;
        assert_eq!(t.store.take_turn(77, Duration::from_secs(30)).await, Ok(paused_when_idle));
    }
}

/// A server finds that a wallet cannot pay, and stands still before it closes the order. By the time it goes on the wallet can
/// pay again, and another server has the turn.
#[tokio::test]
async fn an_order_that_became_good_during_the_pause_is_not_closed() {
    let (mut frozen_in_time, mut step) = (0, 0);
    loop {
        step += 1;
        assert!(step < 100);
        let mut t = Town::new().await;
        let orders = [t.order(0, true, true, 50, 200), t.order(1, true, false, 50, 200)];
        for (who, o) in orders.iter().enumerate() {
            t.server(9).place(o.clone(), t.sign(who, o)).await.expect("accepted");
        }
        let ann = t.users[0].address();
        t.chain.lock().approved.insert(ann, 0);
        let life = Life::frozen_at(step, false);
        let mut settings = Settings::new(CHAIN, EXCHANGE, FIRST);
        // It runs out during the pause.
        (settings.looks, settings.pause, settings.turn) = (2, Duration::from_millis(1), Duration::from_millis(60));
        let store: Mortal<AnyStore> = Mortal(t.store.clone(), life.clone());
        let slow = Service::new(store, t.chain.clone(), settings, 1);
        let run = tokio::spawn(async move { slow.work().await });
        tokio::select! {
            () = life.frozen() => {}
            () = async { while !run.is_finished() { tokio::time::sleep(Duration::from_millis(1)).await } } => break,
        }
        let first = t.store.order(order_hash(&orders[0])).await.expect("answers").expect("is there");
        t.chain.lock().approved.insert(ann, 100 * TOKEN);
        tokio::time::sleep(Duration::from_millis(70)).await;
        life.thaw();
        run.await.expect("ends").expect("no error");
        t.server(3).work().await.expect("works");
        let last = t.store.order(order_hash(&orders[0])).await.expect("answers").expect("is there");
        if first.closed.is_none() {
            frozen_in_time += 1;
            assert_eq!((last.closed, last.filled), (Some(Closed::Filled), 2 * TOKEN), "step {step}");
        }
    }
    assert!(frozen_in_time > 3, "{frozen_in_time} of {step}");
}

#[test]
fn the_clock_notices_a_pause_and_a_store_that_was_away() {
    let c = Clock::default();
    let at = Duration::from_secs(1_000);
    assert_eq!((c.now(), c.age(at)), (None, None));
    assert!(!c.set(at), "the first time says nothing about before");
    assert!(!c.set(at + Duration::from_millis(500)) && !c.set(at), "answers that overtook each other");
    assert!(c.age(at).is_some_and(|age| age < Duration::from_secs(1)));
    assert_eq!(c.age(at + Duration::from_millis(900)), Some(Duration::ZERO));
    assert_eq!(c.age(at + Duration::from_secs(9)), None, "from the future: nobody knows how old it is");
    assert!(c.set(at + Duration::from_secs(60)));
    assert!(c.age(at).is_some_and(|age| age >= Duration::from_secs(60)));
    assert!(c.set(at), "set back");
    let before = c.pauses();
    assert!(c.made(before).and_then(|at| c.age(at)).is_some_and(|age| age < Duration::from_secs(1)));
    let unnoticed = c.made(before).expect("nobody knows yet");
    assert!(c.set(at + Duration::from_secs(3_600)));
    assert_eq!(c.made(before), None, "a part of it is from before the pause");
    assert!(c.age(unnoticed).is_some_and(|age| age > Duration::from_secs(3_000)));
    c.forget();
    assert_eq!(c.age(at), None);
    assert!(c.set(at));
    assert_eq!(c.made(before), None);
    assert!(!c.set(at));
}
