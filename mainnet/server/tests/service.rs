mod common;

use std::time::Duration;

use alloy::primitives::{Address, Bytes};
use alloy::sol_types::{SolCall, SolError};
use common::{CHAIN, EXCHANGE, LosesTurn, Post, START, Smart, TOKEN, Town, no_role, sign, user};
use probex_core::{Exchange, LAUNCH_FEE_BPS, LOT, Market, Order, Refusal, crosses, order_digest, order_hash};
use probex_server::chain::{MarketStatus, Outcome};
use probex_server::service::{MAX_OPEN_ORDERS, MAX_SIGNATURE, WorkError};
use probex_server::{CancelAnswer, Closed, Job, Placed, Record, Reject, Service, Settings, Step, Store};

const BUY: bool = true;
const SELL: bool = false;
const YES: bool = true;
const NO: bool = false;

/// Places an order that has to be accepted.
async fn put(t: &mut Town, who: usize, buy: bool, yes: bool, cents: u8, hundredths: u128) -> Order {
    let o = t.order(who, buy, yes, cents, hundredths);
    let answer = t.server(0).place(o.clone(), t.sign(who, &o)).await;
    assert_eq!(answer, Ok(Placed::Accepted(order_hash(&o))));
    o
}
async fn filled(t: &Town, o: &Order) -> u128 {
    t.store.order(order_hash(o)).await.expect("answers").expect("is there").filled
}
async fn closed(t: &Town, o: &Order) -> Option<Closed> {
    t.store.order(order_hash(o)).await.expect("answers").expect("is there").closed
}

#[tokio::test]
async fn two_orders_match_the_rest_waits_and_a_later_order_takes_it() {
    let mut t = Town::new().await;
    let a = put(&mut t, 0, BUY, YES, 55, 1_000).await;
    assert_eq!(t.server(0).work().await, Ok(vec![Step::Nothing]));
    let b = put(&mut t, 1, BUY, NO, 60, 400).await;
    let steps = t.server(0).work().await.expect("works");
    assert_eq!(
        steps,
        [Step::Done(Job::Match { market: t.id, taker: order_hash(&b), makers: vec![order_hash(&a)] }), Step::Nothing]
    );
    assert_eq!((filled(&t, &a).await, closed(&t, &a).await), (4 * TOKEN, None));
    assert_eq!((filled(&t, &b).await, closed(&t, &b).await), (4 * TOKEN, Some(Closed::Filled)));
    // The waiting order set the price: 45 cents and the fee for the newer one.
    assert_eq!(t.chain.lock().usdc[&t.users[1].address()], 1_000 * TOKEN - 1_800_000 - 18_000);
    put(&mut t, 2, BUY, NO, 45, 1_000).await;
    t.server(0).work().await.expect("works");
    assert_eq!(closed(&t, &a).await, Some(Closed::Filled));
    assert_eq!((t.tokens(0), t.tokens(2)), ((10 * TOKEN, 0), (0, 6 * TOKEN)));
}

#[tokio::test]
async fn an_order_that_cannot_work_is_not_accepted_and_says_why() {
    let mut t = Town::new().await;
    let s = t.server(0);
    let good = t.order(0, BUY, YES, 50, 1_000);
    let change = |f: &dyn Fn(&mut Order)| {
        let mut o = good.clone();
        f(&mut o);
        o
    };
    let refused = |r| Err(Reject::Order(r));
    let cases: Vec<(Order, Result<Placed, Reject>)> = vec![
        (change(&|o| o.marketId = Default::default()), Err(Reject::UnknownMarket)),
        (change(&|o| o.priceCents = 0), refused(Refusal::BadPrice)),
        (change(&|o| o.amount += 1), refused(Refusal::BadAmount)),
        (change(&|o| o.amount = 201 * TOKEN), refused(Refusal::TooLarge)),
        (change(&|o| o.expiry = START), refused(Refusal::Expired)),
        (change(&|o| o.epoch = 1), refused(Refusal::Cancelled)),
        (change(&|o| o.maxFeeBps = LAUNCH_FEE_BPS - 1), refused(Refusal::FeeTooHigh)),
        (change(&|o| o.amount = 199 * LOT), Err(Reject::TooSmall)),
        (change(&|o| o.buy = SELL), Err(Reject::NotEnoughTokens)),
    ];
    for (o, answer) in cases {
        assert_eq!(s.place(o.clone(), t.sign(0, &o)).await, answer);
    }
    assert_eq!(s.place(good.clone(), t.sign(1, &good)).await, refused(Refusal::BadSignature));
    assert_eq!(s.place(good.clone(), Bytes::new()).await, refused(Refusal::BadSignature));
    // A smart wallet may say yes to anything, but not to a signature that fills the list.
    let smart = change(&|o| o.wallet = Address::repeat_byte(0x44));
    {
        let mut w = t.chain.lock();
        w.smart.insert(smart.wallet, Smart::LiesInTheMatch);
        w.usdc.insert(smart.wallet, 100 * TOKEN);
        w.approved.insert(smart.wallet, 100 * TOKEN);
    }
    assert_eq!(s.place(smart.clone(), vec![1; 8_193].into()).await, refused(Refusal::BadSignature));
    assert!(s.place(smart, vec![1; 8_192].into()).await.is_ok());
    let me = t.users[0].address();
    t.chain.lock().approved.insert(me, 5_000_000);
    assert_eq!(s.place(good.clone(), t.sign(0, &good)).await, Err(Reject::NotEnoughApproval));
    t.chain.lock().approved.insert(me, 1_000 * TOKEN);
    t.chain.lock().usdc.insert(me, 5_000_000);
    assert_eq!(s.place(good.clone(), t.sign(0, &good)).await, Err(Reject::NotEnoughUsdc));
    t.chain.lock().usdc.insert(me, 1_000 * TOKEN);
    t.chain.lock().filled.insert(order_hash(&good), None);
    assert_eq!(s.place(good.clone(), t.sign(0, &good)).await, refused(Refusal::Cancelled));
    t.chain.lock().filled.clear();
    t.chain.lock().paused = true;
    assert_eq!(s.place(good.clone(), t.sign(0, &good)).await, Err(Reject::Paused));
    t.chain.lock().paused = false;
    t.chain.lock().offline = true;
    assert!(matches!(s.place(good.clone(), t.sign(0, &good)).await, Err(Reject::Arc(_))));
    t.chain.lock().offline = false;
    let ends = t.market.tradingEnds;
    t.chain.lock().now = ends;
    assert_eq!(s.place(good.clone(), t.sign(0, &good)).await, Err(Reject::TradingEnded));
    t.chain.lock().now = START;
    assert_eq!(s.place(good.clone(), t.sign(0, &good)).await, Ok(Placed::Accepted(order_hash(&good))));
}

#[tokio::test]
async fn open_orders_count_for_the_usdc_the_day_and_the_number_of_orders() {
    let mut t = Town::new().await;
    let me = t.users[0].address();
    // 60 USDC: one order of 50 fits, a second one does not, whatever its market price is now.
    t.chain.lock().usdc.insert(me, 60 * TOKEN);
    let first = put(&mut t, 0, BUY, YES, 50, 10_000).await;
    let o = t.order(0, BUY, NO, 20, 5_000);
    assert_eq!(t.server(0).place(o.clone(), t.sign(0, &o)).await, Err(Reject::NotEnoughUsdc));
    t.server(0).cancel(order_hash(&first), &t.sign_cancel(0, order_hash(&first))).await.expect("answers");
    assert!(t.server(0).place(o.clone(), t.sign(0, &o)).await.is_ok());

    // 500 USDC of buys a day. What was cancelled unfilled does not count; tomorrow starts again.
    let mut t = Town::new().await;
    let mut last = None;
    for _ in 0..5 {
        last = Some(put(&mut t, 0, BUY, YES, 50, 20_000).await);
    }
    let o = t.order(0, BUY, YES, 50, 200);
    assert_eq!(t.server(0).place(o.clone(), t.sign(0, &o)).await, Err(Reject::DayLimit));
    let last = order_hash(&last.expect("placed"));
    t.server(0).cancel(last, &t.sign_cancel(0, last)).await.expect("answers");
    assert!(t.server(0).place(o.clone(), t.sign(0, &o)).await.is_ok());

    let mut t = Town::new().await;
    for _ in 0..MAX_OPEN_ORDERS {
        put(&mut t, 0, BUY, YES, 50, 200).await;
    }
    let o = t.order(0, BUY, YES, 50, 200);
    assert_eq!(t.server(0).place(o.clone(), t.sign(0, &o)).await, Err(Reject::TooManyOpenOrders));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn orders_that_arrive_together_never_use_the_same_usdc_and_repeats_change_nothing() {
    for _ in 0..30 {
        let mut t = Town::new().await;
        t.chain.lock().usdc.insert(t.users[0].address(), 51 * TOKEN);
        let mut tasks = Vec::new();
        for n in 0..12u32 {
            // Four different orders of 50 USDC, each sent three times, to different servers.
            let mut o = t.order(0, BUY, YES, 50, 10_000);
            o.salt = alloy::primitives::U256::from(n % 4);
            let (server, sig) = (t.server(n), t.sign(0, &o));
            tasks.push(tokio::spawn(async move { server.place(o, sig).await }));
        }
        let mut accepted = 0;
        for task in tasks {
            match task.await.expect("ends") {
                Ok(Placed::Accepted(_)) => accepted += 1,
                Ok(Placed::AlreadyThere(_)) | Err(Reject::NotEnoughUsdc | Reject::Busy) => {}
                other => panic!("{other:?}"),
            }
        }
        assert_eq!(accepted, 1);
        assert_eq!(t.store.open_orders(t.id).await.expect("answers").len(), 1);
    }
}

/// The same, step by step: the other order is stored between looking at the USDC and storing this one.
#[tokio::test]
async fn an_order_stored_in_between_makes_the_server_look_again() {
    let mut t = Town::new().await;
    t.chain.lock().usdc.insert(t.users[0].address(), 51 * TOKEN);
    let (first, second) = (t.order(0, BUY, YES, 50, 10_000), t.order(0, BUY, NO, 50, 10_000));
    let (signature, hash) = (t.sign(0, &first), order_hash(&first));
    let record = Record { order: first, signature, hash, seq: 0, placed_at: START, filled: 0, closed: None };
    *t.chain.stored_meanwhile.lock().expect("free") = Some((t.store.clone(), record));
    assert_eq!(t.server(0).place(second.clone(), t.sign(0, &second)).await, Err(Reject::NotEnoughUsdc));
    assert_eq!(t.store.open_orders(t.id).await.expect("answers").len(), 1);
}

#[tokio::test]
async fn a_transaction_that_got_lost_is_sent_again_and_happens_once() {
    let mut t = Town::new().await;
    let a = put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 1, BUY, NO, 50, 200).await;
    t.chain.lock().post = Post::Lost;
    let s = t.server(0);
    let soon = tokio::time::timeout(Duration::from_secs(5), s.work()).await.expect("it does not go on for ever");
    assert!(matches!(soon.expect("works")[..], [Step::Waiting(_)]));
    assert!(matches!(s.work().await.expect("works")[..], [Step::Waiting(_)]));
    let before = t.store.pending().await.expect("answers").expect("under way");
    assert_eq!(before.sent.len(), 1, "the same bytes, not another transaction");
    // After a while a copy with the same number and a higher fee goes out.
    t.chain.lock().now += 31;
    assert!(matches!(s.work().await.expect("works")[..], [Step::Waiting(_)]));
    let after = t.store.pending().await.expect("answers").expect("under way");
    assert_eq!((after.nonce, after.sent.len()), (before.nonce, 2));
    assert!(after.sent[1].fee_per_gas > after.sent[0].fee_per_gas);
    // Another server takes over, and this time it arrives.
    t.chain.lock().post = Post::Mined;
    assert!(matches!(t.server(1).work().await.expect("works")[..], [Step::Done(_), Step::Nothing]));
    assert_eq!(filled(&t, &a).await, 2 * TOKEN);
    assert_eq!(t.chain.lock().mined.len(), 1);
}

#[tokio::test]
async fn copies_that_all_arrived_late_still_happen_once() {
    let mut t = Town::new().await;
    let a = put(&mut t, 0, BUY, YES, 50, 1_000).await;
    let b = put(&mut t, 1, BUY, NO, 50, 1_000).await;
    t.chain.lock().post = Post::Silent;
    let s = t.server(0);
    for _ in 0..4 {
        assert!(matches!(s.work().await.expect("works")[..], [Step::Waiting(_)]));
        t.chain.lock().now += 31;
    }
    assert!(t.chain.lock().mempool.len() >= 3);
    t.chain.mine();
    // Until it is read back nothing new is sent.
    assert_eq!(filled(&t, &a).await, 0);
    let sends = t.chain.lock().sends;
    assert!(matches!(s.work().await.expect("works")[..], [Step::Done(_), Step::Nothing]));
    assert_eq!(t.chain.lock().sends, sends);
    assert_eq!((filled(&t, &a).await, filled(&t, &b).await), (10 * TOKEN, 10 * TOKEN));
    assert_eq!(t.tokens(0), (10 * TOKEN, 0));
    let w = t.chain.lock();
    assert_eq!((w.mined.len(), w.mempool.len()), (1, 0));
}

#[tokio::test]
async fn only_the_server_with_the_turn_sends_and_a_dead_one_is_replaced() {
    let mut t = Town::new().await;
    put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 1, BUY, NO, 50, 200).await;
    assert!(t.store.take_turn(9, Duration::from_millis(60)).await.expect("answers"));
    assert_eq!(t.server(1).round().await, Ok(Step::Busy));
    assert_eq!(t.chain.lock().sends, 0);
    tokio::time::sleep(Duration::from_millis(80)).await;
    // Server 9 wakes up too late: it can no longer store a transaction, and what is not stored is not sent.
    assert!(!t.store.set_pending(9, None).await.expect("answers"));
    assert!(matches!(t.server(1).round().await, Ok(Step::Done(_))));
    // A server that loses its turn in the middle stops before sending.
    put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 1, BUY, NO, 50, 200).await;
    let sends = t.chain.lock().sends;
    assert_eq!(t.server_with(2, Duration::ZERO).round().await, Ok(Step::Busy));
    assert_eq!(t.chain.lock().sends, sends);
}

#[tokio::test]
async fn a_cancelled_order_is_off_the_list_and_the_answer_is_honest_about_a_match_under_way() {
    let mut t = Town::new().await;
    let s = t.server(0);
    let a = put(&mut t, 0, BUY, YES, 50, 200).await;
    let h = order_hash(&a);
    assert_eq!(s.cancel(h, &t.sign_cancel(1, h)).await, Ok(CancelAnswer::BadSignature));
    assert_eq!(s.cancel(h, &t.sign(0, &a)).await, Ok(CancelAnswer::BadSignature), "the order's own signature is not a cancel");
    assert_eq!(s.cancel(Default::default(), &t.sign_cancel(0, h)).await, Ok(CancelAnswer::Unknown));
    assert_eq!(s.cancel(h, &t.sign_cancel(0, h)).await, Ok(CancelAnswer::Cancelled));
    assert_eq!(s.cancel(h, &t.sign_cancel(0, h)).await, Ok(CancelAnswer::AlreadyClosed(Closed::Cancelled)));
    let b = put(&mut t, 1, BUY, NO, 50, 200).await;
    assert_eq!(s.work().await, Ok(vec![Step::Nothing]));
    // Placing the cancelled order again does not bring it back.
    assert_eq!(s.place(a.clone(), t.sign(0, &a)).await, Ok(Placed::AlreadyThere(h)));
    assert_eq!(s.work().await, Ok(vec![Step::Nothing]));

    let c = put(&mut t, 2, BUY, YES, 50, 200).await;
    t.chain.lock().post = Post::Silent;
    s.work().await.expect("works");
    let h = order_hash(&c);
    assert_eq!(s.cancel(h, &t.sign_cancel(2, h)).await, Ok(CancelAnswer::MatchUnderWay));
    t.chain.mine();
    s.work().await.expect("works");
    assert_eq!((filled(&t, &c).await, closed(&t, &c).await), (2 * TOKEN, Some(Closed::Cancelled)));
    assert_eq!(filled(&t, &b).await, 2 * TOKEN);
}

#[tokio::test]
async fn a_cancel_in_the_last_moment_stops_the_match() {
    let mut t = Town::new().await;
    let a = put(&mut t, 0, BUY, YES, 50, 200).await;
    let b = put(&mut t, 1, BUY, NO, 50, 200).await;
    *t.chain.cancelled_at_signing.lock().expect("free") = Some((t.store.clone(), order_hash(&a)));
    assert!(matches!(t.server(0).work().await.expect("works")[..], [Step::Dropped(_), Step::Nothing]));
    assert_eq!(t.chain.lock().sends, 0);
    assert_eq!(closed(&t, &b).await, None);
    assert_eq!(t.store.pending().await, Ok(None));
}

#[tokio::test]
async fn a_cancel_on_arc_counts_without_us() {
    let mut t = Town::new().await;
    let a = put(&mut t, 0, BUY, YES, 50, 200).await;
    let b = put(&mut t, 1, BUY, YES, 50, 200).await;
    t.chain.lock().filled.insert(order_hash(&a), None);
    t.chain.lock().epoch.insert(t.users[1].address(), 1);
    put(&mut t, 2, BUY, NO, 50, 400).await;
    assert_eq!(t.server(0).work().await, Ok(vec![Step::Nothing]));
    assert_eq!((closed(&t, &a).await, closed(&t, &b).await), (Some(Closed::Cancelled), Some(Closed::Cancelled)));
    assert_eq!(t.chain.lock().sends, 0);
}

/// A match is on its way when one of its wallets cancels on Arc or moves its USDC. The other orders did nothing wrong and
/// keep waiting.
#[tokio::test]
async fn an_order_that_fails_during_the_match_leaves_the_others_alone() {
    for newer_fails in [true, false] {
        for how in ["cancels the order", "cancels all", "moves its USDC"] {
            let mut t = Town::new().await;
            let honest = Address::repeat_byte(0x77);
            {
                let mut w = t.chain.lock();
                w.smart.insert(honest, Smart::Honest(t.users[3].address()));
                w.usdc.insert(honest, 100 * TOKEN);
                w.approved.insert(honest, 100 * TOKEN);
                w.post = Post::Silent;
            }
            let s = t.server(0);
            // One side is a smart wallet that always answers the truth.
            let mut smart = t.order(3, BUY, newer_fails, 50, 200);
            smart.wallet = honest;
            let signature = t.sign(3, &smart);
            let (other, plain) = if newer_fails {
                let plain = put(&mut t, 1, BUY, YES, 50, 200).await;
                s.place(smart.clone(), signature).await.expect("accepted");
                (put(&mut t, 2, BUY, NO, 50, 400).await, Some(plain))
            } else {
                let other = put(&mut t, 2, BUY, YES, 50, 200).await;
                s.place(smart.clone(), signature).await.expect("accepted");
                (other, None)
            };
            assert!(matches!(s.work().await.expect("works")[..], [Step::Waiting(_)]));
            {
                let mut w = t.chain.lock();
                match how {
                    "cancels the order" => drop(w.filled.insert(order_hash(&other), None)),
                    "cancels all" => drop(w.epoch.insert(other.wallet, 1)),
                    _ => drop(w.usdc.insert(other.wallet, 0)),
                }
                w.post = Post::Mined;
            }
            t.chain.mine();
            assert!(!t.chain.lock().mined[0].1, "nothing matched");
            assert!(matches!(s.work().await.expect("works")[..], [Step::Done(_), Step::Nothing]));
            let why = if how.starts_with("cancels") { Closed::Cancelled } else { Closed::Refused(Refusal::NoUsdc) };
            assert_eq!(closed(&t, &other).await, Some(why));
            for o in plain.iter().chain([&smart]) {
                assert_eq!(closed(&t, o).await, None, "the newer one fails: {newer_fails}, it {how}");
            }
        }
    }
}

#[tokio::test]
async fn an_order_that_cannot_pay_any_more_is_closed_and_the_others_match() {
    let mut t = Town::new().await;
    let broke = put(&mut t, 0, BUY, YES, 55, 200).await;
    let blocked = put(&mut t, 3, BUY, YES, 54, 200).await;
    let good = put(&mut t, 2, BUY, YES, 50, 200).await;
    {
        let mut w = t.chain.lock();
        w.usdc.insert(t.users[0].address(), 1_099_999);
        w.blocked.insert(t.users[3].address());
    }
    let taker = put(&mut t, 1, BUY, NO, 50, 200).await;
    t.server(0).work().await.expect("works");
    for o in [&broke, &blocked] {
        assert_eq!(closed(&t, o).await, Some(Closed::Refused(Refusal::NoUsdc)));
    }
    assert_eq!((filled(&t, &good).await, filled(&t, &taker).await), (2 * TOKEN, 2 * TOKEN));
    // The same for the newer order.
    put(&mut t, 2, BUY, YES, 50, 200).await;
    let late = put(&mut t, 1, BUY, NO, 50, 200).await;
    t.chain.lock().approved.insert(t.users[1].address(), 0);
    t.server(0).work().await.expect("works");
    assert_eq!(closed(&t, &late).await, Some(Closed::Refused(Refusal::NoUsdc)));
    assert!(t.chain.lock().mined.iter().all(|m| m.1), "nothing was sent that failed");
}

#[tokio::test]
async fn smart_wallets_trade_and_lying_ones_never_stop_the_list() {
    for (how, reason) in [(Smart::LiesInTheMatch, Closed::Skipped), (Smart::LiesWhenMined, Closed::Skipped)] {
        for liar_is_newer in [false, true] {
            let mut t = Town::new().await;
            let liar = Address::repeat_byte(0x77);
            {
                let mut w = t.chain.lock();
                w.smart.insert(liar, how);
                w.usdc.insert(liar, 100 * TOKEN);
                w.approved.insert(liar, 100 * TOKEN);
            }
            let mut bad = t.order(0, BUY, liar_is_newer != YES, 60, 200);
            bad.wallet = liar;
            let s = t.server(0);
            if !liar_is_newer {
                s.place(bad.clone(), Bytes::from_static(b"yes")).await.expect("accepted");
            }
            let a = put(&mut t, 1, BUY, YES, 50, 200).await;
            let b = if liar_is_newer {
                s.place(bad.clone(), Bytes::from_static(b"yes")).await.expect("accepted");
                put(&mut t, 2, BUY, NO, 50, 200).await
            } else {
                put(&mut t, 2, BUY, NO, 50, 200).await
            };
            s.work().await.expect("works");
            assert_eq!((filled(&t, &a).await, filled(&t, &b).await), (2 * TOKEN, 2 * TOKEN), "{how:?} {liar_is_newer}");
            let why = closed(&t, &bad).await;
            assert!(why == Some(reason) || why == Some(Closed::Refused(Refusal::BadSignature)), "{why:?}");
            assert!(t.chain.lock().mined.len() <= 2);
        }
    }
    let mut t = Town::new().await;
    let wallet = Address::repeat_byte(0x55);
    {
        let mut w = t.chain.lock();
        w.smart.insert(wallet, Smart::Honest(user(9).address()));
        w.usdc.insert(wallet, 100 * TOKEN);
        w.approved.insert(wallet, 100 * TOKEN);
    }
    let mut o = t.order(0, BUY, YES, 50, 200);
    o.wallet = wallet;
    let s = t.server(0);
    assert_eq!(s.place(o.clone(), t.sign(0, &o)).await, Err(Reject::Order(Refusal::BadSignature)));
    s.place(o.clone(), sign(&user(9), order_digest(&o, &t.chain.domain))).await.expect("accepted");
    put(&mut t, 1, BUY, NO, 50, 200).await;
    s.work().await.expect("works");
    assert_eq!(filled(&t, &o).await, 2 * TOKEN);
}

#[tokio::test]
async fn time_ends_orders_and_a_final_market_is_paid_out() {
    let mut t = Town::new().await;
    let s = t.server(0);
    let mut short = t.order(3, BUY, YES, 60, 200);
    short.expiry = START + 10;
    s.place(short.clone(), t.sign(3, &short)).await.expect("accepted");
    t.chain.lock().now = START + 10;
    put(&mut t, 0, BUY, YES, 50, 1_000).await;
    put(&mut t, 1, BUY, NO, 50, 600).await;
    s.work().await.expect("works");
    assert_eq!(closed(&t, &short).await, Some(Closed::Expired));
    let rest = put(&mut t, 2, BUY, YES, 40, 300).await;
    let ends = t.market.tradingEnds;
    t.chain.lock().now = ends;
    assert_eq!(s.work().await, Ok(vec![Step::Nothing]));
    assert_eq!(closed(&t, &rest).await, Some(Closed::Expired));
    t.chain.lock().status.insert(t.id, MarketStatus::Final(Outcome::Yes));
    t.chain.lock().post = Post::Lost;
    assert!(matches!(s.work().await.expect("works")[..], [Step::Waiting(Job::PayOut { .. })]));
    t.chain.lock().post = Post::Mined;
    let paid = Job::PayOut { market: t.id, wallets: vec![t.users[0].address()] };
    assert_eq!(s.work().await, Ok(vec![Step::Done(paid), Step::Nothing]));
    assert_eq!(t.chain.lock().usdc[&t.users[0].address()], 1_000 * TOKEN - 3 * TOKEN + 6 * TOKEN);
    assert!(t.store.markets().await.expect("answers").is_empty(), "finished");
}

#[tokio::test]
async fn a_pause_and_an_arc_that_does_not_answer_send_nothing_and_lose_nothing() {
    let mut t = Town::new().await;
    let a = put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 1, BUY, NO, 50, 200).await;
    t.chain.lock().paused = true;
    assert_eq!(t.server(0).work().await, Ok(vec![Step::Nothing]));
    t.chain.lock().paused = false;
    t.chain.lock().offline = true;
    assert!(matches!(t.server(0).work().await, Err(WorkError::Arc(_))));
    assert_eq!(t.chain.lock().sends, 0);
    assert_eq!(closed(&t, &a).await, None);
    t.chain.lock().offline = false;
    t.server(1).work().await.expect("works");
    assert_eq!(filled(&t, &a).await, 2 * TOKEN);
}

#[tokio::test]
async fn a_full_market_fills_the_last_part_and_then_waits_for_room() {
    let mut t = Town::new().await;
    t.chain.lock().limit_market = 3 * TOKEN + 9_999;
    let a = put(&mut t, 0, BUY, YES, 50, 1_000).await;
    put(&mut t, 1, BUY, NO, 50, 1_000).await;
    assert_eq!(t.server(0).work().await.expect("works").len(), 2);
    assert_eq!((filled(&t, &a).await, closed(&t, &a).await), (3 * TOKEN, None));
    t.chain.lock().limit_market = 5 * TOKEN;
    t.server(0).work().await.expect("works");
    assert_eq!(filled(&t, &a).await, 5 * TOKEN);
}

/// Every request places an order and then works, on one server or on several, with no work afterwards.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn no_order_is_left_behind_when_requests_arrive_together() {
    for same_server in [true, false] {
        for _ in 0..12 {
            let mut t = Town::new().await;
            let one = std::sync::Arc::new(t.server_that_waits(1));
            let mut tasks = Vec::new();
            for n in 0..12u32 {
                let who = usize::try_from(n % 4).expect("small");
                let o = t.order(who, BUY, n % 2 == 0, 50, 300 + u128::from(n) * 40);
                let sig = t.sign(who, &o);
                let s = if same_server { one.clone() } else { std::sync::Arc::new(t.server_that_waits(n + 1)) };
                tasks.push(tokio::spawn(async move {
                    s.place(o, sig).await.expect("accepted");
                    s.work().await.expect("works")
                }));
            }
            for task in tasks {
                assert_ne!(task.await.expect("ends").last(), Some(&Step::Busy));
            }
            let open = t.store.open_orders(t.id).await.expect("answers");
            for (i, a) in open.iter().enumerate() {
                assert!(open[..i].iter().all(|b| !crosses(&a.order, &b.order)), "two open orders match");
            }
            let w = t.chain.lock();
            assert!(w.mined.iter().all(|m| m.1));
            assert_eq!(usize::try_from(w.sends).expect("small"), w.mined.len(), "nothing was sent twice");
        }
    }
}

#[tokio::test]
async fn the_fee_stops_rising_at_its_limit_and_the_same_bytes_go_out_again() {
    let mut t = Town::new().await;
    put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 1, BUY, NO, 50, 200).await;
    t.chain.lock().post = Post::Lost;
    t.chain.lock().most_fee = 150;
    for _ in 0..8 {
        t.server(0).work().await.expect("works");
        t.chain.lock().now += 31;
    }
    let p = t.store.pending().await.expect("answers").expect("under way");
    assert_eq!(p.sent.iter().map(|s| s.fee_per_gas).collect::<Vec<_>>(), [100, 126, 150]);
}

struct Dice(u64);
impl Dice {
    fn roll(&mut self, n: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % n
    }
}

/// Arc does not answer while a match is read back. However often that is repeated, only the order that was passed over is closed.
#[tokio::test]
async fn a_read_that_fails_halfway_changes_nothing() {
    for liar in [false, true] {
        for reads in 0..4u32 {
            let mut t = Town::new().await;
            let a = put(&mut t, 0, BUY, YES, 50, 200).await;
            let mut b = t.order(2, BUY, YES, 50, 200);
            if liar {
                b.wallet = Address::repeat_byte(0x77);
                let mut w = t.chain.lock();
                w.smart.insert(b.wallet, Smart::LiesWhenMined);
                w.usdc.insert(b.wallet, 100 * TOKEN);
                w.approved.insert(b.wallet, 100 * TOKEN);
            }
            t.server(0).place(b.clone(), t.sign(2, &b)).await.expect("accepted");
            let c = put(&mut t, 3, BUY, YES, 50, 200).await;
            t.chain.lock().post = Post::Silent;
            let taker = put(&mut t, 1, BUY, NO, 50, 1_000).await;
            assert!(matches!(t.server(0).work().await.expect("works")[..], [Step::Waiting(_)]));
            t.chain.lock().post = Post::Mined;
            t.chain.mine();
            for _ in 0..3 {
                t.chain.lock().order_reads = Some(reads);
                assert!(t.server(0).round().await.is_err());
            }
            t.server(0).work().await.expect("works");
            assert_eq!((closed(&t, &a).await, closed(&t, &c).await), (Some(Closed::Filled), Some(Closed::Filled)));
            assert_eq!(closed(&t, &b).await, Some(if liar { Closed::Skipped } else { Closed::Filled }));
            let part = if liar { 4 * TOKEN } else { 6 * TOKEN };
            assert_eq!((filled(&t, &taker).await, closed(&t, &taker).await), (part, None), "after {reads} reads");
        }
    }
}

/// What a server read may be old when it no longer has the turn. It closes nobody, and the next one does it.
#[tokio::test]
async fn a_server_that_lost_its_turn_while_reading_back_blames_nobody() {
    let mut t = Town::new().await;
    let mut liar = t.order(2, BUY, YES, 60, 200);
    liar.wallet = Address::repeat_byte(0x77);
    {
        let mut w = t.chain.lock();
        w.smart.insert(liar.wallet, Smart::LiesWhenMined);
        w.usdc.insert(liar.wallet, 100 * TOKEN);
        w.approved.insert(liar.wallet, 100 * TOKEN);
        w.post = Post::Silent;
    }
    t.server(0).place(liar.clone(), Bytes::from_static(b"yes")).await.expect("accepted");
    put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 1, BUY, NO, 50, 1_000).await;
    t.server(0).work().await.expect("works");
    t.chain.mine();
    assert_eq!(t.server_with(1, Duration::ZERO).round().await, Ok(Step::Busy));
    assert_eq!(closed(&t, &liar).await, None);
    t.server(2).work().await.expect("works");
    assert_eq!(closed(&t, &liar).await, Some(Closed::Skipped));
}

/// Two smart wallets lied, and the server stopped after closing the first. The next one closes the second at once.
#[tokio::test]
async fn blaming_goes_on_where_it_stopped() {
    let mut t = Town::new().await;
    let liars = [0x77, 0x78].map(|b| Order { wallet: Address::repeat_byte(b), ..t.order(2, BUY, YES, 60, 200) });
    for o in &liars {
        {
            let mut w = t.chain.lock();
            w.smart.insert(o.wallet, Smart::LiesWhenMined);
            w.usdc.insert(o.wallet, 100 * TOKEN);
            w.approved.insert(o.wallet, 100 * TOKEN);
            w.post = Post::Silent;
        }
        t.server(0).place(o.clone(), Bytes::from_static(b"yes")).await.expect("accepted");
    }
    let taker = put(&mut t, 1, BUY, NO, 50, 400).await;
    t.server(0).work().await.expect("works");
    t.chain.mine();
    t.store.update(order_hash(&liars[0]), 0, Some(Closed::Skipped)).await.expect("answers");
    t.server(1).work().await.expect("works");
    assert_eq!((closed(&t, &liars[1]).await, closed(&t, &taker).await), (Some(Closed::Skipped), None));
    assert_eq!(t.chain.lock().mined.len(), 1, "no second transaction for nothing");
}

/// Each waiting order that was filled is one trade, with the price and the fee Arc used, however often it is read back.
#[tokio::test]
async fn trades_are_written_down_once_with_what_really_happened() {
    let mut t = Town::new().await;
    let a = put(&mut t, 0, BUY, YES, 55, 200).await;
    let b = put(&mut t, 2, BUY, YES, 50, 200).await;
    t.chain.lock().post = Post::Silent;
    // It would pay up to 60 cents for NO, and pays 45 and 50.
    let taker = put(&mut t, 1, BUY, NO, 60, 300).await;
    t.server(0).work().await.expect("works");
    t.chain.lock().post = Post::Mined;
    t.chain.mine();
    for reads in 0..3 {
        t.chain.lock().order_reads = Some(reads);
        assert!(t.server(0).round().await.is_err());
    }
    t.server(0).work().await.expect("works");
    // A sale of tokens: only the price changes hands.
    let sale = put(&mut t, 0, SELL, YES, 40, 100).await;
    t.server(0).work().await.expect("works");
    let trades = t.store.trades(t.id).await.expect("answers");
    let short: Vec<_> =
        trades.iter().map(|x| (x.maker, x.taker, x.amount, x.yes_cents, x.maker_usdc, x.taker_usdc, x.fee, x.volume)).collect();
    let (h, taker) = (order_hash, order_hash(&taker));
    assert_eq!(
        short,
        [
            (h(&a), taker, 2_000_000, 55, 1_100_000, 900_000, 9_000, 2_000_000),
            (h(&b), taker, 1_000_000, 50, 500_000, 500_000, 5_000, 1_000_000),
            (h(&b), h(&sale), 1_000_000, 50, 500_000, 500_000, 5_000, 500_000),
        ]
    );
    assert!(trades.iter().all(|x| x.tx.is_some() && x.at == START));
    assert_eq!(t.chain.lock().fees, 19_000);
}

/// The operator role is taken away or moved while the server runs. That is not the fault of any order.
#[tokio::test]
async fn a_server_without_its_role_closes_no_orders_and_says_so() {
    let mut t = Town::new().await;
    let a = put(&mut t, 0, BUY, YES, 50, 200).await;
    let taker = put(&mut t, 1, BUY, NO, 50, 200).await;
    t.chain.lock().role_gone = true;
    assert_eq!(t.server(0).work().await, Err(WorkError::Refused(no_role())));
    assert_eq!((closed(&t, &a).await, closed(&t, &taker).await), (None, None));
    t.chain.lock().role_gone = false;
    t.server(0).work().await.expect("works");
    assert_eq!(filled(&t, &taker).await, 2 * TOKEN);
}

/// Every waiting order was passed over, and trying the first one alone fails for a reason that is not about it.
#[tokio::test]
async fn the_first_order_alone_is_only_blamed_for_its_own_fault() {
    let nothing = || Bytes::from(Exchange::NothingMatched {}.abi_encode());
    for (why, is_error) in [
        (Exchange::Paused {}.abi_encode().into(), false),
        (Exchange::TooLate {}.abi_encode().into(), false),
        (no_role(), true),
        (Bytes::new(), true),
    ] {
        let mut t = Town::new().await;
        let orders = [
            put(&mut t, 0, BUY, YES, 50, 200).await,
            put(&mut t, 2, BUY, YES, 50, 200).await,
            put(&mut t, 1, BUY, NO, 50, 400).await,
        ];
        t.chain.lock().refusals = vec![nothing(), why];
        assert_eq!(t.server(0).round().await.is_err(), is_error);
        for o in &orders {
            assert_eq!(closed(&t, o).await, None);
        }
        // The first one is to blame when it is refused alone as well.
        t.chain.lock().refusals = vec![nothing(), nothing()];
        t.server(0).work().await.expect("works");
        assert_eq!(closed(&t, &orders[0]).await, Some(Closed::Skipped));
        assert_eq!(filled(&t, &orders[1]).await, 2 * TOKEN);
    }
}

/// USDC refuses the newer order only when the match is tried, because it was spent a moment ago.
#[tokio::test]
async fn a_newer_order_whose_usdc_just_left_is_closed() {
    let mut t = Town::new().await;
    let a = put(&mut t, 0, BUY, YES, 50, 200).await;
    let taker = put(&mut t, 1, BUY, NO, 50, 200).await;
    *t.chain.spent_at_trial.lock().expect("free") = Some(taker.wallet);
    assert_eq!(t.server(0).work().await, Ok(vec![Step::Nothing]));
    assert_eq!((closed(&t, &a).await, closed(&t, &taker).await), (None, Some(Closed::Refused(Refusal::NoUsdc))));
}

/// The issuer of USDC stops it for everybody. No order is to blame, nothing is sent, and it goes on by itself afterwards.
#[tokio::test]
async fn usdc_that_is_stopped_closes_nobody() {
    for in_the_trial in [false, true] {
        let mut t = Town::new().await;
        let orders = [
            put(&mut t, 0, BUY, YES, 50, 200).await,
            put(&mut t, 2, BUY, YES, 55, 200).await,
            put(&mut t, 1, BUY, NO, 50, 400).await,
        ];
        {
            let mut w = t.chain.lock();
            (w.stops_at_trial, w.usdc_stopped) = (in_the_trial, !in_the_trial);
        }
        for _ in 0..3 {
            assert_eq!(t.server(0).work().await, Err(WorkError::UsdcStopped));
        }
        for o in &orders {
            assert_eq!(closed(&t, o).await, None, "in the trial: {in_the_trial}");
        }
        assert_eq!(t.chain.lock().sends, 0);
        {
            let mut w = t.chain.lock();
            (w.stops_at_trial, w.usdc_stopped) = (false, false);
        }
        t.server(0).work().await.expect("works");
        assert_eq!(filled(&t, &orders[2]).await, 4 * TOKEN);
        // One wallet that is blocked is still closed.
        let blocked = put(&mut t, 0, BUY, YES, 50, 200).await;
        t.chain.lock().blocked.insert(blocked.wallet);
        put(&mut t, 1, BUY, NO, 50, 200).await;
        t.server(0).work().await.expect("works");
        assert_eq!(closed(&t, &blocked).await, Some(Closed::Refused(Refusal::NoUsdc)));
    }
}

/// While USDC is stopped the contract would keep back what it owes. Sales of a pair and payouts wait instead.
#[tokio::test]
async fn nothing_is_paid_out_while_usdc_is_stopped() {
    let mut t = Town::new().await;
    put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 1, BUY, NO, 50, 200).await;
    t.server(0).work().await.expect("works");
    let a = put(&mut t, 0, SELL, YES, 50, 100).await;
    put(&mut t, 1, SELL, NO, 50, 100).await;
    let sends = t.chain.lock().sends;
    t.chain.lock().usdc_stopped = true;
    assert_eq!(t.server(0).work().await, Err(WorkError::UsdcStopped));
    {
        let mut w = t.chain.lock();
        w.now = t.market.closeTime;
        let id = t.id;
        w.status.insert(id, MarketStatus::Final(Outcome::Yes));
    }
    assert_eq!(t.server(0).work().await, Err(WorkError::UsdcStopped));
    assert_eq!(filled(&t, &a).await, 0);
    assert_eq!(t.chain.lock().sends, sends);
    t.chain.lock().usdc_stopped = false;
    t.server(0).work().await.expect("works");
    assert_eq!(t.chain.lock().total_locked(), 0);
}

/// The user was told "Cancelled", then the server stopped between storing the match and its last look.
#[tokio::test]
async fn a_cancelled_order_is_not_sent_by_the_next_server() {
    for cancels in [true, false] {
        let mut t = Town::new().await;
        let a = put(&mut t, 0, BUY, YES, 50, 200).await;
        let b = put(&mut t, 1, BUY, NO, 50, 200).await;
        // The note a server writes, without anything having arrived.
        t.chain.lock().post = Post::Lost;
        t.server(0).work().await.expect("works");
        let mut note = t.store.pending().await.expect("answers").expect("under way");
        assert!(note.released);
        note.released = false;
        assert!(t.store.take_turn(9, Duration::from_secs(5)).await.expect("answers"));
        t.store.set_pending(9, None).await.expect("answers");
        let h = order_hash(&a);
        if cancels {
            assert_eq!(t.server(1).cancel(h, &t.sign_cancel(0, h)).await, Ok(CancelAnswer::Cancelled));
        }
        t.store.set_pending(9, Some(note)).await.expect("answers");
        t.store.end_turn(9).await.expect("answers");
        t.chain.lock().post = Post::Mined;
        t.server(2).work().await.expect("works");
        assert_eq!(filled(&t, &a).await, if cancels { 0 } else { 2 * TOKEN });
        assert_eq!(filled(&t, &b).await, filled(&t, &a).await);
        assert_eq!(t.chain.lock().mined.len(), usize::from(!cancels));
    }
}

/// Another server took over between storing the match and releasing it. Only that one may send now.
#[tokio::test]
async fn a_server_that_loses_its_turn_before_releasing_sends_nothing() {
    let mut t = Town::new().await;
    let a = put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 1, BUY, NO, 50, 200).await;
    let slow = Service::new(LosesTurn(t.store.clone()), t.chain.clone(), Settings::new(CHAIN, EXCHANGE), 1);
    assert_eq!(slow.round().await, Ok(Step::Busy));
    assert_eq!(t.chain.lock().sends, 0);
    assert!(!t.store.pending().await.expect("answers").expect("is written down").released);
    t.store.end_turn(9).await.expect("answers");
    assert!(matches!(t.server(2).work().await.expect("works")[..], [Step::Dropped(_), Step::Done(_), Step::Nothing]));
    assert_eq!((filled(&t, &a).await, t.chain.lock().mined.len()), (2 * TOKEN, 1));
}

/// One market that cannot be read, or whose gas cannot be estimated, does not hold up the next one.
#[tokio::test]
async fn trouble_in_one_market_does_not_stop_the_others() {
    for no_estimate in [false, true] {
        let mut t = Town::new().await;
        let (first, a) = (t.id, put(&mut t, 0, BUY, YES, 50, 200).await);
        put(&mut t, 1, BUY, NO, 50, 200).await;
        let s = t.server(0);
        t.id = s.add_market(Market { termsHash: [2; 32].into(), ..t.market.clone() }).await.expect("stored");
        let b = put(&mut t, 0, BUY, YES, 50, 200).await;
        put(&mut t, 1, BUY, NO, 50, 200).await;
        {
            let mut w = t.chain.lock();
            *(if no_estimate { &mut w.no_estimate } else { &mut w.unreadable }) = Some(first);
        }
        assert!(matches!(s.work().await, Err(WorkError::Arc(_))), "it is reported");
        assert_eq!((filled(&t, &a).await, filled(&t, &b).await), (0, 2 * TOKEN));
        {
            let mut w = t.chain.lock();
            (w.no_estimate, w.unreadable) = (None, None);
        }
        s.work().await.expect("works");
        assert_eq!(filled(&t, &a).await, 2 * TOKEN);
    }
}

#[tokio::test]
async fn a_cancel_has_the_same_limit_for_a_signature() {
    let mut t = Town::new().await;
    let mut o = t.order(0, BUY, YES, 50, 200);
    o.wallet = Address::repeat_byte(0x77);
    {
        let mut w = t.chain.lock();
        w.smart.insert(o.wallet, Smart::LiesInTheMatch);
        w.usdc.insert(o.wallet, 100 * TOKEN);
        w.approved.insert(o.wallet, 100 * TOKEN);
    }
    let s = t.server(0);
    s.place(o.clone(), Bytes::from_static(b"yes")).await.expect("accepted");
    let h = order_hash(&o);
    assert_eq!(s.cancel(h, &vec![1; MAX_SIGNATURE + 1].into()).await, Ok(CancelAnswer::BadSignature));
    assert_eq!(s.cancel(h, &vec![1; MAX_SIGNATURE].into()).await, Ok(CancelAnswer::Cancelled));
}

/// Orders, cancels, lost and late transactions, empty wallets, and three servers working at the same time.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn random_days_with_failures_end_with_the_list_and_arc_in_agreement() {
    let (mut matches, mut waits, mut mined, mut failed, mut no_answers, mut skipped) = (0, 0, 0, 0, 0, 0);
    for seed in 1..=25u64 {
        let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let mut t = Town::new().await;
        let all = t.chain.lock().all_usdc();
        let mut placed: Vec<(usize, Order)> = Vec::new();
        for _ in 0..80 {
            let who = usize::try_from(dice.roll(4)).expect("small");
            match dice.roll(10) {
                0..=5 => {
                    let cents = u8::try_from(40 + dice.roll(21)).expect("small");
                    let o = t.order(who, dice.roll(4) > 0, dice.roll(2) == 0, cents, u128::from(300 + dice.roll(1_500)));
                    let sig = t.sign(who, &o);
                    // Two servers get the same order.
                    let (one, two) = (t.server(1), t.server(2));
                    let (r, _) = tokio::join!(one.place(o.clone(), sig.clone()), two.place(o.clone(), sig));
                    if r.is_ok() {
                        placed.push((who, o));
                    }
                }
                6 if !placed.is_empty() => {
                    let (who, o) = &placed[usize::try_from(dice.roll(placed.len() as u64)).expect("small")];
                    let h = order_hash(o);
                    t.server(3).cancel(h, &t.sign_cancel(*who, h)).await.expect("answers");
                }
                7 => {
                    let address = t.users[who].address();
                    let sum = if dice.roll(2) == 0 { 0 } else { u128::MAX / 2 };
                    t.chain.lock().approved.insert(address, sum);
                }
                8 => {
                    let mut w = t.chain.lock();
                    w.post = [Post::Mined, Post::Mined, Post::Lost, Post::Silent][usize::try_from(dice.roll(4)).expect("small")];
                    w.now += dice.roll(40);
                }
                _ => t.chain.mine(),
            }
            if dice.roll(3) == 0 {
                if dice.roll(3) == 0 {
                    t.chain.lock().order_reads = Some(u32::try_from(dice.roll(8)).expect("small"));
                }
                let servers: Vec<_> = (1..=3).map(|n| t.server(n)).collect();
                let tasks: Vec<_> = servers.into_iter().map(|s| tokio::spawn(async move { s.work().await })).collect();
                for task in tasks {
                    match task.await.expect("ends") {
                        Ok(steps) => {
                            for step in steps {
                                matches += u32::from(matches!(step, Step::Done(_)));
                                waits += u32::from(matches!(step, Step::Waiting(_)));
                            }
                        }
                        Err(WorkError::Arc(_)) => no_answers += 1,
                        Err(e) => panic!("{e}"),
                    }
                }
                t.chain.lock().order_reads = None;
            }
            assert_eq!(t.chain.lock().all_usdc(), all);
        }
        t.chain.lock().post = Post::Mined;
        t.server(1).work().await.expect("works");
        let w = t.chain.lock().clone();
        let mut open: Vec<Order> = Vec::new();
        for (_, o) in &placed {
            let r = t.store.order(order_hash(o)).await.expect("answers").expect("is there");
            let there = w.filled.get(&r.hash).copied().unwrap_or(Some(0)).expect("nobody cancelled there");
            assert_eq!(r.filled, there, "seed {seed}");
            assert!(r.filled <= o.amount);
            if r.closed == Some(Closed::Skipped) {
                // Rightly so: a match went through without it, although it was one of the waiting orders.
                skipped += 1;
                let passed = |call: &Bytes| {
                    let c = Exchange::matchOrdersCall::abi_decode(call).expect("a match");
                    c.makers.iter().any(|m| order_hash(m) == r.hash)
                };
                assert!(w.mined.iter().any(|(call, ok)| *ok && passed(call)), "seed {seed}: skipped for nothing");
            }
            if r.closed.is_none() {
                open.push(o.clone());
            }
        }
        for (i, a) in open.iter().enumerate() {
            assert!(open[..i].iter().all(|b| !crosses(a, b)), "seed {seed}: two open orders match and nobody did it");
        }
        mined += w.mined.len();
        failed += w.mined.iter().filter(|m| !m.1).count();
        let sides = w.tokens.values().fold((0, 0), |s, x| (s.0 + x.yes, s.1 + x.no));
        assert_eq!(sides, (w.total_locked(), w.total_locked()));
        for (call, _) in &w.mined {
            assert!(Exchange::matchOrdersCall::abi_decode(call).is_ok());
        }
    }
    // One fails only when a wallet withdrew its approval while the transaction was on its way.
    assert!(failed * 10 < mined, "{failed} of {mined}");
    assert!(matches > 150 && waits > 20 && no_answers > 20, "{matches} {waits} {no_answers} {skipped}");
}
