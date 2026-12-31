//! What every store must do, tried on the one in memory and on a real Postgres.
//!
//!   EXCHANGE_TEST_DATABASE=postgres://probex_test@127.0.0.1:55433/postgres cargo test -p probex-server --test store -- --include-ignored

mod common;

use std::time::Duration;

use alloy::primitives::{Address, B256, Bytes, U256};
use common::stores::{AnyStore, new_tables, open};
use probex_core::{LOT, Market, Order, Refusal, Terms, market_id, order_hash};
use probex_server::chain::Outcome;
use probex_server::history::{Event, Match, What};
use probex_server::store::{Added, Inserted, Pending, Signed};
use probex_server::{Closed, Job, MemoryStore, Record, Store};

/// Two servers that share what is stored.
type Two = (AnyStore, AnyStore);

async fn memory() -> Two {
    let s = MemoryStore::default();
    (AnyStore::Memory(s.clone()), AnyStore::Memory(s))
}
async fn postgres() -> Two {
    let url = new_tables().await;
    (AnyStore::Postgres(open(&url).await), AnyStore::Postgres(open(&url).await))
}

macro_rules! on_both {
    ($($name:ident)*) => {
        mod in_memory {
            $(#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
            async fn $name() {
                super::$name(super::memory().await).await;
            })*
        }
        mod in_postgres {
            $(#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
            #[ignore = "needs Postgres"]
            async fn $name() {
                super::$name(super::postgres().await).await;
            })*
        }
    };
}
on_both! {
    a_market_keeps_its_first_words_and_a_finished_one_is_only_left_out_of_the_work
    a_hidden_market_is_gone_for_good
    the_largest_numbers_and_every_reason_come_back
    a_wallet_stores_one_order_at_a_time
    the_same_order_twice_is_stored_once
    an_order_only_goes_forward
    a_place_in_the_line_never_shows_up_late
    orders_of_a_wallet_are_the_open_ones_and_the_new_ones
    every_event_comes_back_once_and_in_order
    no_block_is_jumped_over
    the_same_events_at_the_same_moment_count_once
    one_server_has_the_turn_until_it_runs_out
    many_servers_and_one_turn
    only_the_turn_changes_the_note
    only_the_turn_closes_an_order_and_the_clock_goes_on
}

fn id(n: u8) -> B256 {
    B256::repeat_byte(n)
}
fn who(n: u8) -> Address {
    Address::repeat_byte(n)
}

fn terms(n: u8) -> Terms {
    Terms {
        category: "culture".into(),
        question: format!("Is \"{n}\" a number? 100% \\ 'yes' – 是的 🎲"),
        rule: "YES if it is.".into(),
        if_unclear: "It is cancelled.".into(),
        source_name: "Euclid".into(),
        source_url: "https://euclid.example/?a=1&b=%20".into(),
    }
}

fn market(n: u8) -> (B256, Market) {
    let m = Market {
        termsHash: terms(n).hash(),
        tradingEnds: 1_800_000_000,
        closeTime: 1_800_000_001,
        cancelTime: 1_800_500_000,
        disputeWindow: 86_400,
        bond: 50_000_000,
        feeBps: 100,
    };
    (market_id(&m), m)
}

async fn listed(s: &AnyStore, n: u8) -> B256 {
    let (id, m) = market(n);
    assert_eq!(s.add_market(id, m, Some(terms(n))).await, Ok(Added::New));
    id
}

fn order(market: B256, wallet: Address, salt: u64) -> Record {
    let order = Order {
        wallet,
        marketId: market,
        buy: true,
        yes: false,
        priceCents: 40,
        amount: 500 * LOT,
        maxFeeBps: 100,
        expiry: 1_800_000_000,
        epoch: 3,
        salt: U256::from(salt),
    };
    let hash = order_hash(&order);
    Record { order, signature: vec![7; 65].into(), hash, seq: 0, placed_at: 1_000 + salt, filled: 0, closed: None }
}

/// Stores an order whatever other orders the wallet stores at the same time.
async fn put(s: &AnyStore, r: &Record) {
    loop {
        let version = s.wallet_version(r.order.wallet).await.expect("answers");
        match s.insert(r.clone(), version).await.expect("answers") {
            Inserted::Stored => return,
            Inserted::WalletChanged => {}
            other => panic!("{other:?}"),
        }
    }
}

async fn read(s: &AnyStore, r: &Record) -> Record {
    s.order(r.hash).await.expect("answers").expect("is there")
}

fn same(a: &Record, b: &Record) -> bool {
    let mut b = b.clone();
    b.seq = a.seq;
    format!("{a:?}") == format!("{b:?}")
}

async fn a_market_keeps_its_first_words_and_a_finished_one_is_only_left_out_of_the_work((a, b): Two) {
    let (one, m) = market(1);
    assert_eq!((a.market(one).await, a.terms(one).await), (Ok(None), Ok(None)));
    assert_eq!(a.add_market(one, m.clone(), None).await, Ok(Added::New));
    assert_eq!((b.market(one).await, b.terms(one).await), (Ok(Some(m.clone())), Ok(None)));
    assert_eq!(b.add_market(one, m.clone(), Some(terms(1))).await, Ok(Added::AlreadyThere));
    assert_eq!(a.add_market(one, m.clone(), Some(terms(9))).await, Ok(Added::AlreadyThere));
    assert_eq!(a.add_market(one, m.clone(), None).await, Ok(Added::AlreadyThere));
    assert_eq!(a.terms(one).await, Ok(Some(terms(1))));
    let two = listed(&a, 2).await;
    a.finish_market(one).await.expect("stored");
    a.finish_market(one).await.expect("stored");
    a.finish_market(id(99)).await.expect("nothing to do");
    let ids = |list: Vec<(B256, Market)>| list.into_iter().map(|(id, _)| id).collect::<Vec<_>>();
    assert_eq!(ids(b.markets().await.expect("answers")), [two]);
    assert_eq!(ids(b.all_markets().await.expect("answers")), [one, two]);
    assert_eq!(b.market(one).await, Ok(Some(m)));
}

async fn a_hidden_market_is_gone_for_good((a, b): Two) {
    let (gone, stays) = (listed(&a, 1).await, listed(&a, 2).await);
    let (r, other, late) = (order(gone, who(1), 1), order(stays, who(1), 2), order(gone, who(2), 3));
    put(&a, &r).await;
    put(&a, &other).await;
    assert_eq!(a.hide_market(5, gone).await, Ok(false), "without the turn");
    assert!(a.take_turn(5, Duration::from_secs(30)).await.expect("answers"));
    assert_eq!(b.hide_market(6, gone).await, Ok(false), "with the turn of another server");
    assert!(b.market(gone).await.expect("answers").is_some());
    assert_eq!(a.hide_market(5, gone).await, Ok(true));
    assert_eq!(a.hide_market(5, gone).await, Ok(true));
    assert_eq!(a.hide_market(5, id(99)).await, Ok(true), "nothing to hide");

    assert_eq!((b.market(gone).await, b.terms(gone).await), (Ok(None), Ok(None)));
    assert_eq!(b.markets().await.expect("answers").len(), 1);
    assert_eq!(b.all_markets().await.expect("answers").len(), 1);
    assert_eq!((read(&b, &r).await.closed, read(&b, &other).await.closed), (Some(Closed::Expired), None));
    assert_eq!(b.insert(late.clone(), 0).await, Ok(Inserted::NoMarket));
    assert_eq!((b.wallet_version(who(2)).await, b.order(late.hash).await.expect("answers").is_none()), (Ok(0), true));
    assert_eq!(b.insert(order(id(99), who(2), 4), 0).await, Ok(Inserted::NoMarket), "a market nobody knows");
    assert_eq!(b.add_market(gone, market(1).1, Some(terms(1))).await, Ok(Added::Hidden));
    assert_eq!(b.market(gone).await, Ok(None));
}

async fn the_largest_numbers_and_every_reason_come_back((a, b): Two) {
    let m = Market {
        termsHash: id(1),
        tradingEnds: u64::MAX,
        closeTime: u64::MAX - 1,
        cancelTime: u64::MAX - 2,
        disputeWindow: u64::MAX - 3,
        bond: u128::MAX,
        feeBps: 200,
    };
    let at = market_id(&m);
    a.add_market(at, m.clone(), None).await.expect("stored");
    assert_eq!(b.market(at).await, Ok(Some(m)));
    let reasons = Refusal::ALL.into_iter().map(Closed::Refused);
    let all = [Closed::Filled, Closed::Cancelled, Closed::Expired, Closed::Skipped].into_iter().chain(reasons);
    for (n, why) in (0u64..).zip(all.map(Some).chain([None])) {
        let mut r = order(at, who(3), n);
        r.order.amount = u128::MAX - u128::MAX % LOT;
        (r.order.expiry, r.order.epoch, r.order.salt) = (u64::MAX, u64::MAX - 1, U256::MAX - U256::from(n));
        (r.order.maxFeeBps, r.order.priceCents, r.order.buy, r.order.yes) = (u16::MAX, 99, n % 2 == 0, n % 3 == 0);
        (r.filled, r.closed) = (r.order.amount - 1, why);
        r.signature = Bytes::from(vec![0xFE; if n == 0 { 8_192 } else { 1 }]);
        r.hash = order_hash(&r.order);
        assert_eq!(a.insert(r.clone(), n).await, Ok(Inserted::Stored));
        assert!(same(&read(&b, &r).await, &r), "{why:?}");
        let open = order(at, who(4), n);
        assert_eq!(a.insert(open.clone(), n).await, Ok(Inserted::Stored));
        a.update(open.hash, 0, why).await.expect("stored");
        assert_eq!(read(&b, &open).await.closed, why);
    }
}

async fn a_wallet_stores_one_order_at_a_time((a, b): Two) {
    let m = listed(&a, 1).await;
    assert_eq!(a.wallet_version(who(1)).await, Ok(0));
    for round in 0..20u64 {
        // Both servers looked at the wallet at the same version. Only one of them may store.
        let (x, y) = (order(m, who(1), 100 + round), order(m, who(1), 200 + round));
        let version = a.wallet_version(who(1)).await.expect("answers");
        assert_eq!(version, round);
        let (p, q) = tokio::join!(
            tokio::spawn({
                let (a, x) = (a.clone(), x.clone());
                async move { a.insert(x, version).await }
            }),
            tokio::spawn({
                let (b, y) = (b.clone(), y.clone());
                async move { b.insert(y, version).await }
            }),
        );
        let answers = [p.expect("ends"), q.expect("ends")];
        assert!(answers.contains(&Ok(Inserted::Stored)) && answers.contains(&Ok(Inserted::WalletChanged)), "{answers:?}");
        let stored = [a.order(x.hash).await, a.order(y.hash).await].map(|r| r.expect("answers").is_some());
        assert!(stored[0] != stored[1]);
    }
    assert_eq!(a.insert(order(m, who(1), 1), 19).await, Ok(Inserted::WalletChanged), "an old version");
    assert_eq!(a.insert(order(m, who(1), 1), 21).await, Ok(Inserted::WalletChanged), "a version that never was");
    assert_eq!(a.insert(order(m, who(2), 1), 1).await, Ok(Inserted::WalletChanged), "the same for a wallet without orders");
    assert_eq!((a.wallet_version(who(1)).await, a.wallet_version(who(2)).await), (Ok(20), Ok(0)));
}

async fn the_same_order_twice_is_stored_once((a, b): Two) {
    let m = listed(&a, 1).await;
    for n in 0..20u64 {
        let r = order(m, who(1), n);
        let (p, q) = tokio::join!(
            tokio::spawn({
                let (a, r) = (a.clone(), r.clone());
                async move { a.insert(r, n).await }
            }),
            tokio::spawn({
                let (b, r) = (b.clone(), r.clone());
                async move { b.insert(r, n).await }
            }),
        );
        let answers = [p.expect("ends"), q.expect("ends")];
        assert!(answers.contains(&Ok(Inserted::Stored)) && answers.contains(&Ok(Inserted::AlreadyThere)), "{answers:?}");
        // Known before the version is looked at, also when the wallet stored others since.
        assert_eq!(a.insert(r.clone(), 0).await, Ok(Inserted::AlreadyThere));
        assert!(same(&read(&b, &r).await, &r));
    }
    assert_eq!(a.wallet_version(who(1)).await, Ok(20));
    assert_eq!(a.open_orders(m).await.expect("answers").len(), 20);
}

async fn an_order_only_goes_forward((a, b): Two) {
    let m = listed(&a, 1).await;
    let r = order(m, who(1), 1);
    put(&a, &r).await;
    assert!(a.traders(m).await.expect("answers").is_empty());
    a.update(r.hash, 30_000, None).await.expect("stored");
    b.update(r.hash, 10_000, None).await.expect("stored");
    assert_eq!((read(&a, &r).await.filled, read(&a, &r).await.closed), (30_000, None));
    assert_eq!(b.traders(m).await, Ok(vec![who(1)]));
    a.update(r.hash, 0, Some(Closed::Cancelled)).await.expect("stored");
    b.update(r.hash, 50_000, Some(Closed::Filled)).await.expect("stored");
    a.update(r.hash, 0, None).await.expect("stored");
    assert_eq!((read(&b, &r).await.filled, read(&b, &r).await.closed), (50_000, Some(Closed::Cancelled)));
    assert!(a.open_orders(m).await.expect("answers").is_empty());
    a.update(id(9), 1, None).await.expect("an order nobody knows");
    // Many servers at once: the largest one stays.
    let r = order(m, who(1), 2);
    put(&a, &r).await;
    let all = (1..=40u128).map(|n| {
        let (s, hash) = (if n % 2 == 0 { a.clone() } else { b.clone() }, r.hash);
        tokio::spawn(async move { s.update(hash, (n * 7 % 41) * LOT, None).await })
    });
    for one in all.collect::<Vec<_>>() {
        one.await.expect("ends").expect("stored");
    }
    assert_eq!(read(&a, &r).await.filled, 40 * LOT);
}

/// Matching looks at the line while orders arrive. Whoever is behind an order it saw must stay behind it.
async fn a_place_in_the_line_never_shows_up_late((a, b): Two) {
    let m = listed(&a, 1).await;
    let writers: Vec<_> = (1..=12u8)
        .map(|w| {
            let s = if w % 2 == 0 { a.clone() } else { b.clone() };
            tokio::spawn(async move {
                for n in 0..25 {
                    put(&s, &order(m, who(w), n)).await;
                }
            })
        })
        .collect();
    let mut seen: Vec<B256> = Vec::new();
    let mut looks = 0;
    while seen.len() < 300 {
        let done = writers.iter().all(|w| w.is_finished());
        let now: Vec<B256> = a.open_orders(m).await.expect("answers").iter().map(|r| r.hash).collect();
        assert!(now.starts_with(&seen), "an order got a place before one that was seen already");
        assert!(!done || now.len() == 300, "an order is missing");
        seen = now;
        looks += 1;
        tokio::task::yield_now().await;
    }
    assert!(looks > 3, "{looks}");
    let all = b.open_orders(m).await.expect("answers");
    assert!(all.is_sorted_by_key(|r| r.seq) && all.windows(2).all(|w| w[0].seq != w[1].seq));
}

async fn orders_of_a_wallet_are_the_open_ones_and_the_new_ones((a, b): Two) {
    let (one, two) = (listed(&a, 1).await, listed(&a, 2).await);
    let rs = [order(one, who(1), 1), order(two, who(1), 2), order(one, who(1), 3), order(one, who(2), 4)];
    for r in &rs {
        put(&a, r).await;
    }
    a.update(rs[0].hash, 0, Some(Closed::Expired)).await.expect("stored");
    a.update(rs[1].hash, 0, Some(Closed::Skipped)).await.expect("stored");
    let of = async |since: u64| {
        let found = b.wallet_orders(who(1), since).await.expect("answers");
        found.iter().map(|r| r.order.salt.to::<u64>()).collect::<Vec<_>>()
    };
    assert_eq!((of(0).await, of(1_002).await, of(1_003).await), (vec![1, 2, 3], vec![2, 3], vec![3]));
    assert_eq!(of(u64::MAX).await, [3], "only the open ones");
    assert_eq!(b.open_orders(one).await.expect("answers").len(), 2);
    assert!(b.wallet_orders(who(9), 0).await.expect("answers").is_empty());
}

fn events(m: B256) -> Vec<Event> {
    let matched = Match {
        market: m,
        maker: who(1),
        taker: who(2),
        maker_order: id(3),
        taker_order: id(4),
        maker_buys: true,
        maker_yes: false,
        taker_buys: false,
        taker_yes: true,
        cents: 99,
        amount: u128::MAX,
        fee: u128::MAX - 1,
    };
    let kinds = [
        What::Matched(matched),
        What::Merged { market: m, wallet: who(1), amount: u128::MAX },
        What::PaidOut { market: m, wallet: who(2), yes: u128::MAX, no: 0, usdc: 1 },
        What::Held { wallet: who(1), usdc: u128::MAX },
        What::Sent { wallet: who(2), usdc: 5 },
        What::Proposed { market: m, outcome: Outcome::Yes },
        What::Disputed { market: m },
        What::Final { market: m, outcome: Outcome::No },
        What::Final { market: id(8), outcome: Outcome::Cancelled },
        What::BondLost { usdc: 50_000_000 },
        What::FeesSent { usdc: 0 },
    ];
    let place = |n: u64| Event {
        block: 10 + n / 3,
        index: n % 3,
        at: 5_000 + n,
        tx: B256::with_last_byte(n as u8),
        what: What::Disputed { market: m },
    };
    (0..).zip(kinds).map(|(n, what)| Event { what, ..place(n) }).collect()
}

async fn every_event_comes_back_once_and_in_order((a, b): Two) {
    let m = listed(&a, 1).await;
    let all = events(m);
    let mut mixed = all.clone();
    mixed.reverse();
    assert_eq!(a.history_next().await, Ok(0));
    assert_eq!(a.add_events(10, 20, mixed).await, Ok(true));
    // The first reading stays: Arc never takes a block back.
    let other = Event { what: What::BondLost { usdc: 1 }, ..all[0].clone() };
    assert_eq!(b.add_events(10, 20, vec![other]).await, Ok(true));
    assert_eq!(b.events().await, Ok(all.clone()));
    assert_eq!(b.market_events(m).await.expect("answers"), all[..3]);
    let mine = [0, 1, 3].map(|i| all[i].clone());
    assert_eq!(b.wallet_events(who(1)).await.expect("answers"), mine);
    let theirs = [0, 2, 4].map(|i| all[i].clone());
    assert_eq!(b.wallet_events(who(2)).await.expect("answers"), theirs);
    assert_eq!(b.traders(m).await, Ok(vec![who(1), who(2)]));
    assert!(b.traders(id(8)).await.expect("answers").is_empty());
}

async fn no_block_is_jumped_over((a, b): Two) {
    let e = events(id(1));
    assert_eq!(a.add_events(10, 20, e[..1].to_vec()).await, Ok(true));
    assert_eq!(b.add_events(22, 30, e[1..2].to_vec()).await, Ok(false));
    assert_eq!((b.history_next().await, b.events().await.expect("answers").len()), (Ok(21), 1));
    assert_eq!(b.add_events(5, 7, Vec::new()).await, Ok(true));
    assert_eq!(b.history_next().await, Ok(21), "a server that read less does not turn it back");
    assert_eq!(b.add_events(21, 21, e[1..2].to_vec()).await, Ok(true));
    assert_eq!((a.history_next().await, a.events().await.expect("answers").len()), (Ok(22), 2));
}

async fn the_same_events_at_the_same_moment_count_once((a, b): Two) {
    let e = events(id(1));
    for round in 0..20u64 {
        let (from, to) = (100 + round * 10, 109 + round * 10);
        let these: Vec<Event> = e.iter().map(|x| Event { block: from + x.block % 10, ..x.clone() }).collect();
        let tasks: Vec<_> = [&a, &b, &a, &b]
            .into_iter()
            .map(|s| {
                let (s, these) = (s.clone(), these.clone());
                tokio::spawn(async move { s.add_events(from, to, these).await })
            })
            .collect();
        for task in tasks {
            assert_eq!(task.await.expect("ends"), Ok(true));
        }
        assert_eq!(a.history_next().await, Ok(to + 1));
        assert_eq!(b.events().await.expect("answers").len() as u64, (round + 1) * 11);
    }
}

async fn one_server_has_the_turn_until_it_runs_out((a, b): Two) {
    let (one, two) = (u64::from(u32::MAX) << 32, 7);
    assert_eq!(a.take_turn(one, Duration::from_millis(400)).await, Ok(true));
    assert_eq!(b.take_turn(two, Duration::from_secs(30)).await, Ok(false));
    assert_eq!(a.take_turn(one, Duration::from_secs(30)).await, Ok(false), "not even the one that has it");
    b.end_turn(two).await.expect("changes nothing");
    assert_eq!(b.take_turn(two, Duration::from_secs(30)).await, Ok(false));
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(a.set_pending(one, None).await, Ok(false), "it ran out");
    assert_eq!(b.take_turn(two, Duration::from_secs(30)).await, Ok(true));
    a.end_turn(one).await.expect("changes nothing");
    assert_eq!(a.take_turn(one, Duration::from_secs(30)).await, Ok(false));
    b.end_turn(two).await.expect("ends");
    assert_eq!(a.take_turn(one, Duration::from_secs(30)).await, Ok(true));
}

async fn many_servers_and_one_turn((a, b): Two) {
    for round in 0..10u64 {
        let tasks: Vec<_> = (1..=16u64)
            .map(|n| {
                let s = if n % 2 == 0 { a.clone() } else { b.clone() };
                tokio::spawn(async move { s.take_turn(round * 100 + n, Duration::from_secs(30)).await.map(|got| (n, got)) })
            })
            .collect();
        let mut winners = Vec::new();
        for task in tasks {
            let (n, got) = task.await.expect("ends").expect("answers");
            winners.extend(got.then_some(n));
        }
        assert_eq!(winners.len(), 1);
        a.end_turn(round * 100 + winners[0]).await.expect("ends");
    }
}

fn note(released: bool) -> Pending {
    let signed = |n: u8| Signed { hash: id(n), raw: vec![n; 300].into(), fee_per_gas: u128::MAX - u128::from(n) };
    Pending {
        job: Job::Match { market: id(1), taker: id(2), makers: vec![id(3), id(4)] },
        before: vec![(id(2), 0), (id(3), u128::MAX), (id(4), u128::from(u64::MAX) + 1)],
        call: vec![0xAB; 5].into(),
        nonce: u64::MAX,
        sent: vec![signed(1), signed(2)],
        since: u64::MAX - 1,
        released,
    }
}

async fn only_the_turn_changes_the_note((a, b): Two) {
    assert_eq!(a.pending().await, Ok(None));
    assert_eq!(a.set_pending(1, Some(note(false))).await, Ok(false));
    assert_eq!(a.pending().await, Ok(None));
    assert_eq!(a.take_turn(1, Duration::from_secs(30)).await, Ok(true));
    assert_eq!(a.set_pending(1, Some(note(false))).await, Ok(true));
    assert_eq!(b.pending().await, Ok(Some(note(false))));
    assert_eq!(a.set_pending(1, Some(note(true))).await, Ok(true));
    assert_eq!(b.set_pending(2, None).await, Ok(false));
    a.end_turn(1).await.expect("ends");
    assert_eq!(a.set_pending(1, None).await, Ok(false));
    // The next server finds what the last one left.
    assert_eq!(b.take_turn(2, Duration::from_secs(30)).await, Ok(true));
    assert_eq!(b.pending().await, Ok(Some(note(true))));
    let pay = Pending { job: Job::PayOut { market: id(1), wallets: vec![who(1)] }, before: Vec::new(), ..note(true) };
    assert_eq!(b.set_pending(2, Some(pay.clone())).await, Ok(true));
    assert_eq!(a.pending().await, Ok(Some(pay)));
    assert_eq!(b.set_pending(2, None).await, Ok(true));
    assert_eq!(a.pending().await, Ok(None));
}

async fn only_the_turn_closes_an_order_and_the_clock_goes_on((a, b): Two) {
    let m = listed(&a, 1).await;
    let (r, other) = (order(m, who(1), 1), order(m, who(1), 2));
    put(&a, &r).await;
    put(&a, &other).await;
    a.update(r.hash, 30_000, None).await.expect("stored");
    assert_eq!(a.close_order(1, r.hash, Closed::Skipped).await, Ok(false));
    assert_eq!(a.take_turn(1, Duration::from_millis(400)).await, Ok(true));
    assert_eq!(b.close_order(2, r.hash, Closed::Skipped).await, Ok(false));
    assert_eq!(read(&a, &r).await.closed, None);
    let why = Closed::Refused(Refusal::NoUsdc);
    assert_eq!(a.close_order(1, r.hash, why).await, Ok(true));
    assert_eq!(a.close_order(1, r.hash, Closed::Skipped).await, Ok(true), "it has the turn, and the first reason stays");
    assert_eq!((read(&b, &r).await.filled, read(&b, &r).await.closed), (30_000, Some(why)));
    let before = a.now().await.expect("answers");
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(a.close_order(1, other.hash, why).await, Ok(false), "it ran out");
    assert_eq!(read(&b, &other).await.closed, None);
    let passed = b.now().await.expect("answers") - before;
    assert!((Duration::from_millis(450)..Duration::from_secs(5)).contains(&passed), "{passed:?}");
}
