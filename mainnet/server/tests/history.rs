//! What happened before, read from the events of the contract: every amount to the unit, once, and never a part as the whole.

mod common;

use alloy::primitives::{Address, B256};
use common::stores::{AnyStore, new_store};
use common::{EXCHANGE, FIRST, Fake, START, TOKEN, Town};
use probex_core::{Order, Terms, order_hash};
use probex_server::chain::{MarketStatus, Outcome};
use probex_server::history::{What, market_sums, wallet_sums};
use probex_server::views::{MarketView, PortfolioView};
use probex_server::{Closed, Job, Placed, Service, Settings, Step, Store};
use std::time::Duration;

const BUY: bool = true;
const SELL: bool = false;
const YES: bool = true;
const NO: bool = false;

async fn put(t: &mut Town, who: usize, buy: bool, yes: bool, cents: u8, hundredths: u128) -> Order {
    let o = t.order(who, buy, yes, cents, hundredths);
    assert_eq!(t.server(0).place(o.clone(), t.sign(who, &o)).await, Ok(Placed::Accepted(order_hash(&o))));
    t.server(0).work().await.expect("works");
    o
}

async fn town() -> Town {
    let t = Town::new().await;
    words(&t).await;
    t
}
async fn words(t: &Town) {
    let words = Terms {
        category: "economics".into(),
        question: "Will it rain?".into(),
        rule: "YES if it rains.".into(),
        if_unclear: "It is cancelled.".into(),
        source_name: "The office".into(),
        source_url: "https://weather.example".into(),
    };
    t.words(words).await;
}

async fn market(s: &Service<AnyStore, Fake>, id: B256) -> MarketView {
    s.market_view(id).await.expect("answers").expect("is there")
}
async fn portfolio(s: &Service<AnyStore, Fake>, wallet: Address) -> PortfolioView {
    let markets = s.markets_view().await.expect("answers");
    s.portfolio_view(wallet, &markets).await.expect("answers")
}
fn n(text: &str) -> u128 {
    text.parse().expect("a whole number")
}

/// Each waiting order that was filled is one trade, with the price and the fee Arc used, however often it is read.
#[tokio::test]
async fn trades_are_what_arc_did_to_the_unit_and_count_once() {
    let mut t = town().await;
    let a = put(&mut t, 0, BUY, YES, 55, 200).await;
    let b = put(&mut t, 2, BUY, YES, 50, 200).await;
    // It would pay up to 60 cents for NO, and pays 45 and 50. Then a sale: only the price changes hands.
    let taker = put(&mut t, 1, BUY, NO, 60, 300).await;
    let sale = put(&mut t, 0, SELL, YES, 40, 100).await;
    let s = t.server(1);
    for _ in 0..3 {
        s.read_history().await.expect("reads");
    }
    let events = t.store.market_events(t.id).await.expect("answers");
    let short: Vec<_> = events
        .iter()
        .map(|e| {
            let What::Matched(m) = &e.what else { panic!("only matches") };
            (m.maker_order, m.taker_order, m.amount, m.yes_cents(), m.maker_usdc(), m.taker_usdc(), m.fee, m.volume())
        })
        .collect();
    let (h, taker) = (order_hash, order_hash(&taker));
    assert_eq!(
        short,
        [
            (h(&a), taker, 2_000_000, 55, 1_100_000, 900_000, 9_000, 2_000_000),
            (h(&b), taker, 1_000_000, 50, 500_000, 500_000, 5_000, 1_000_000),
            (h(&b), h(&sale), 1_000_000, 50, 500_000, 500_000, 5_000, 500_000),
        ]
    );
    assert!(events.iter().all(|e| e.at == START && e.tx != B256::ZERO));
    let sums = market_sums(&events).expect("adds up");
    assert_eq!((sums.volume, sums.locked, sums.last), (3_500_000, 3_000_000, Some((50, START))));
    assert_eq!(t.chain.lock().fees, 19_000);
    // The next reading starts a little before the end of the last one, and never before the exchange was made.
    assert!(t.chain.lock().ranges.iter().all(|r| r.0 >= FIRST));
}

#[tokio::test]
async fn it_reads_in_ranges_a_node_accepts_and_a_restart_changes_nothing() {
    let mut t = town().await;
    put(&mut t, 0, BUY, YES, 50, 800).await;
    for i in 1..=4 {
        t.chain.lock().height += 700;
        put(&mut t, i % 3 + 1, BUY, NO, 50, 200).await;
    }
    let before = {
        let s = t.server(1);
        s.read_history().await.expect("reads");
        (market(&s, t.id).await.volume, t.store.market_events(t.id).await.expect("answers"))
    };
    assert_eq!(before.0, Some("8000000".into()));
    t.restart().await;
    words(&t).await;
    t.chain.lock().most_range = 90;
    t.chain.lock().ranges.clear();
    let s = t.server(1);
    assert_eq!(market(&s, t.id).await.volume, None, "nothing is read yet");
    s.read_history().await.expect("reads");
    assert_eq!((market(&s, t.id).await.volume, t.store.market_events(t.id).await.expect("answers")), before);
    let ranges = t.chain.lock().ranges.clone();
    assert!(ranges.len() > 20 && ranges.iter().all(|r| r.1 - r.0 < 90), "{ranges:?}");
    // No block is left out.
    assert_eq!(ranges[0].0, FIRST);
    assert!(ranges.windows(2).all(|w| w[1].0 == w[0].1 + 1));
}

/// A town whose history is 25 questions long, read by nobody.
async fn long_history() -> Town {
    let t = town().await;
    t.chain.lock().height = FIRST + 245_000;
    t
}

#[tokio::test]
async fn a_node_that_is_asked_too_often_gets_the_same_question_again() {
    let t = long_history().await;
    t.chain.lock().log_limit = Some((12, 3));
    t.server(1).read_history().await.expect("reads");
    let asked: Vec<_> = t.chain.lock().asked.iter().map(|a| (a.0, a.1)).collect();
    assert_eq!(asked.len(), 25 + 3);
    assert!(asked[12..16].iter().all(|a| *a == asked[12]), "the refused range stays as large as it was: {asked:?}");
    let ranges = t.chain.lock().ranges.clone();
    assert!(ranges.len() == 25 && ranges[..24].iter().all(|r| r.1 - r.0 == 9_999), "{ranges:?}");
    assert_eq!(t.store.history_next().await, Ok(FIRST + 245_001));
}

/// Some nodes use the same words for a question that is too large.
#[tokio::test]
async fn a_node_that_never_stops_saying_too_often_gets_smaller_questions_and_then_an_error() {
    let t = long_history().await;
    t.chain.lock().log_limit = Some((2, 1_000));
    assert!(t.server(1).read_history().await.is_err());
    let asked = t.chain.lock().asked.clone();
    assert!(asked.len() < 60 && asked.last().is_some_and(|a| a.0 == a.1), "{} questions", asked.len());
    assert_eq!(t.store.history_next().await, Ok(FIRST + 20_000), "what was read stays");
}

#[tokio::test]
async fn it_waits_between_two_questions_and_longer_after_a_refusal_but_never_before_the_first() {
    const PAUSE: Duration = Duration::from_millis(60);
    let t = town().await;
    t.chain.lock().height = FIRST + 35_000;
    let gaps = |t: &Town| -> Vec<Duration> {
        let asked = std::mem::take(&mut t.chain.lock().asked);
        asked.windows(2).map(|w| w[1].2 - w[0].2).collect()
    };
    t.server_with_pause(PAUSE).read_history().await.expect("reads");
    let g = gaps(&t);
    assert!(g.len() == 3 && g.iter().all(|gap| *gap >= PAUSE), "{g:?}");
    // The usual reading is one question, at once: this one would otherwise take an hour.
    let slow = t.server_with_pause(Duration::from_secs(3_600));
    tokio::time::timeout(Duration::from_secs(5), slow.read_history()).await.expect("at once").expect("reads");
    assert!(gaps(&t).is_empty());

    t.chain.lock().height += 35_000;
    t.chain.lock().log_limit = Some((1, 2));
    t.server_with_pause(PAUSE).read_history().await.expect("reads");
    let g = gaps(&t);
    assert!(g[0] >= PAUSE && g[1] >= PAUSE * 2 && g[2] >= PAUSE * 4, "{g:?}");
    // After any other refusal too.
    t.chain.lock().height += 5_000;
    t.chain.lock().most_range = 2_000;
    t.server_with_pause(PAUSE).read_history().await.expect("reads");
    let g = gaps(&t);
    assert!(g.len() > 3 && g.iter().all(|gap| *gap >= PAUSE), "{g:?}");
}

/// A part is never shown as the whole, and matching does not wait for the history.
#[tokio::test]
async fn while_a_part_is_missing_nothing_is_said_and_orders_go_on() {
    let mut t = town().await;
    put(&mut t, 0, BUY, YES, 50, 600).await;
    put(&mut t, 1, BUY, NO, 50, 200).await;
    t.chain.lock().height += 1_000;
    put(&mut t, 2, BUY, NO, 50, 200).await;
    t.restart().await;
    words(&t).await;
    t.chain.lock().most_range = 300;
    // Far enough for the first match, not for the second one.
    t.chain.lock().log_reads = Some(12);
    let s = t.server(1);
    s.read_history().await.expect_err("it stops halfway");
    assert!(!t.store.market_events(t.id).await.expect("answers").is_empty(), "a part is there");
    let (m, p) = (market(&s, t.id).await, portfolio(&s, t.users[0].address()).await);
    assert_eq!((m.volume, m.last_match.is_none(), m.locked.as_str()), (None, true, "4000000"));
    assert!(!p.complete);
    // What the wallet holds comes from the contract, so it is known; what it paid is not.
    assert_eq!((p.markets[0].yes.as_str(), p.markets[0].history.is_none()), ("4000000", true));

    put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 3, BUY, NO, 50, 200).await;
    assert_eq!(t.tokens(3), (0, 2 * TOKEN), "matched all the same");

    t.chain.lock().log_reads = None;
    s.read_history().await.expect("goes on");
    let (m, p) = (market(&s, t.id).await, portfolio(&s, t.users[0].address()).await);
    assert_eq!((m.volume.as_deref(), p.complete), (Some("6000000"), true));
    let yes = &p.markets[0].history.as_ref().expect("known").yes;
    assert_eq!((yes.bought.as_str(), yes.paid.as_str(), yes.fees.as_str()), ("6000000", "3000000", "0"));
    // A node that stopped answering later: what it said is only good for a moment.
    let mut settings = Settings::new(common::CHAIN, EXCHANGE, FIRST);
    settings.good_for = Duration::from_millis(50);
    let s = Service::new(t.store.clone(), t.chain.clone(), settings, 2);
    s.read_history().await.expect("reads");
    tokio::time::sleep(Duration::from_millis(60)).await;
    assert_eq!(market(&s, t.id).await.volume, None);
    assert!(!portfolio(&s, t.users[0].address()).await.complete);
}

/// Some nodes are a few blocks behind and answer with less, without an error.
#[tokio::test]
async fn a_node_that_is_behind_is_noticed_and_read_again() {
    let mut t = town().await;
    put(&mut t, 0, BUY, YES, 50, 600).await;
    put(&mut t, 1, BUY, NO, 50, 200).await;
    t.chain.lock().logs_behind = 1;
    let s = t.server(1);
    s.read_history().await.expect("it says nothing");
    let p = portfolio(&s, t.users[1].address()).await;
    assert_eq!((market(&s, t.id).await.volume, p.complete, p.markets.len()), (None, false, 1));
    assert!(p.markets[0].history.is_none());
    t.chain.lock().logs_behind = 0;
    t.chain.lock().height += 3;
    s.read_history().await.expect("reads");
    assert_eq!(market(&s, t.id).await.volume.as_deref(), Some("2000000"));
    assert!(portfolio(&s, t.users[1].address()).await.complete);
}

/// The order list is empty after a restart. Everybody is paid all the same.
#[tokio::test]
async fn winners_are_paid_after_a_restart_too() {
    let mut t = town().await;
    put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 1, BUY, NO, 50, 200).await;
    t.restart().await;
    t.chain.lock().now = t.market.closeTime + 90_000;
    t.chain.lock().status.insert(t.id, MarketStatus::Final(Outcome::No));
    let s = t.server(1);
    assert_eq!(s.work().await, Ok(vec![Step::Nothing]), "nobody is known yet");
    s.read_history().await.expect("reads");
    let paid = Job::PayOut { market: t.id, wallets: vec![t.users[1].address()] };
    assert_eq!(s.work().await, Ok(vec![Step::Done(paid), Step::Nothing]));
}

/// Buys, sales, a merge, a result and a payment USDC refused: the sums are exactly what left and entered the wallet.
#[tokio::test]
async fn a_portfolio_is_exactly_what_the_wallet_paid_and_got() {
    let mut t = town().await;
    let ann = t.users[0].address();
    let rest = put(&mut t, 0, BUY, YES, 55, 1_000).await;
    put(&mut t, 1, BUY, NO, 47, 600).await;
    // Ann takes NO from Ben: she is the newer order and pays the fee.
    put(&mut t, 1, SELL, NO, 47, 333).await;
    put(&mut t, 0, BUY, NO, 48, 333).await;
    // She ends two pairs, sells two YES, and two orders wait.
    t.chain.lock().merge(t.id, ann, 2 * TOKEN);
    put(&mut t, 0, SELL, YES, 60, 200).await;
    put(&mut t, 2, BUY, YES, 61, 200).await;
    let waits = put(&mut t, 0, BUY, YES, 30, 1_000).await;
    let s = t.server(1);
    s.read_history().await.expect("reads");
    let p = portfolio(&s, ann).await;
    assert!(p.complete && p.other_markets.is_empty());
    assert_eq!(p.orders.iter().map(|o| o.hash).collect::<Vec<_>>(), [order_hash(&waits), order_hash(&rest)]);
    let m = &p.markets[0];
    let h = m.history.as_ref().expect("known");
    let has = t.tokens(0);
    assert_eq!((n(&m.yes), n(&m.no)), has);
    let spent = |h: &probex_server::views::HistoryView| [&h.yes, &h.no].iter().map(|x| n(&x.paid) + n(&x.fees)).sum::<u128>();
    let got = |h: &probex_server::views::HistoryView| {
        [&h.yes, &h.no].iter().map(|x| n(&x.got)).sum::<u128>() + n(&h.merged) + n(&h.paid_out)
    };
    assert!(n(&h.no.fees) > 0 && n(&h.merged) == 2 * TOKEN);
    assert_eq!(t.chain.lock().usdc[&ann], 1_000 * TOKEN - spent(h) + got(h), "to the unit");
    // Oldest first, and every line has its transaction.
    assert_eq!(h.lines.iter().map(|l| l.kind).collect::<Vec<_>>()[..2], ["buy", "buy"]);
    assert!(
        h.lines
            .iter()
            .any(|l| l.kind == "merge" && (l.yes.as_str(), l.no.as_str(), l.usdc.as_str()) == ("2000000", "2000000", "2000000"))
    );

    // YES wins while USDC refuses Ann's address. The contract keeps the payment.
    {
        let mut w = t.chain.lock();
        w.now = t.market.closeTime + 90_000;
        w.status.insert(t.id, MarketStatus::Final(Outcome::Yes));
    }
    s.read_history().await.expect("reads");
    let p = portfolio(&s, ann).await;
    let (m, h) = (&p.markets[0], p.markets[0].history.as_ref().expect("known"));
    assert_eq!((m.market.outcome, n(&m.yes), n(&h.paid_out)), (Some("yes"), has.0, 0), "won, and not paid yet");
    t.chain.lock().blocked.insert(ann);
    let before = t.chain.lock().usdc[&ann];
    s.work().await.expect("works");
    s.read_history().await.expect("reads");
    let p = portfolio(&s, ann).await;
    let h = p.markets[0].history.as_ref().expect("known");
    let line = h.lines.last().expect("the payout");
    assert_eq!((n(&p.held), n(&h.paid_out), line.kind, line.held), (has.0, has.0, "payout", true));
    assert_eq!((t.chain.lock().usdc[&ann], p.markets[0].yes.as_str()), (before, "0"));
    // It is sent later: nothing is held any more, and it still counts once.
    t.chain.lock().blocked.clear();
    t.chain.lock().send_unpaid(ann);
    s.read_history().await.expect("reads");
    let p = portfolio(&s, ann).await;
    let h = p.markets[0].history.as_ref().expect("known");
    assert_eq!((n(&p.held), n(&h.paid_out), h.lines.last().expect("the payout").held), (0, has.0, false));
    assert_eq!(t.chain.lock().usdc[&ann], 1_000 * TOKEN - spent(h) + got(h), "to the unit");
}

/// The contract is right. When the events do not explain what a wallet holds, its costs are not known.
#[tokio::test]
async fn tokens_that_the_events_do_not_explain_have_no_cost() {
    let mut t = town().await;
    put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 1, BUY, NO, 50, 200).await;
    let s = t.server(1);
    s.read_history().await.expect("reads");
    t.chain.lock().tokens.get_mut(&(t.id, t.users[0].address())).expect("holds").yes += TOKEN;
    let p = portfolio(&s, t.users[0].address()).await;
    assert_eq!((p.complete, p.markets[0].yes.as_str(), p.markets[0].history.is_none()), (false, "3000000", true));
    assert!(portfolio(&s, t.users[1].address()).await.complete, "nobody else is affected");
    // A market with only a waiting order is there too, so the page knows the question.
    put(&mut t, 3, BUY, YES, 20, 1_000).await;
    let waiting = portfolio(&s, t.users[3].address()).await;
    assert_eq!((waiting.complete, waiting.orders.len(), waiting.markets.len()), (true, 1, 1));
    assert!(waiting.markets[0].history.as_ref().is_some_and(|h| h.lines.is_empty()));
    let empty = portfolio(&s, Address::repeat_byte(7)).await;
    assert_eq!((empty.complete, empty.markets.len(), empty.orders.len()), (true, 0, 0));
}

/// A wallet can cancel on Arc without asking us. The list follows.
#[tokio::test]
async fn a_cancel_on_arc_takes_the_order_off_the_list() {
    let mut t = town().await;
    let a = put(&mut t, 0, BUY, YES, 40, 300).await;
    let b = put(&mut t, 0, BUY, YES, 41, 300).await;
    let c = put(&mut t, 1, BUY, YES, 42, 300).await;
    let s = t.server(1);
    s.read_history().await.expect("reads");
    assert_eq!(t.store.open_orders(t.id).await.expect("answers").len(), 3);
    let closed = async |o: &Order| t.store.order(order_hash(o)).await.expect("answers").expect("is there").closed;
    t.chain.lock().cancel_order(&a);
    s.read_history().await.expect("reads");
    assert_eq!((closed(&a).await, closed(&b).await), (Some(Closed::Cancelled), None));
    // Asking for one order looks at Arc itself, also while the events cannot be read.
    t.chain.lock().log_reads = Some(0);
    t.chain.lock().cancel_order(&c);
    let view = s.order_view(order_hash(&c)).await.expect("answers").expect("is there");
    assert_eq!((view.state, view.reason), ("closed", Some("cancelled")));
    t.chain.lock().cancel_all(a.wallet);
    assert!(portfolio(&s, a.wallet).await.orders.is_empty(), "so does the wallet");
    assert_eq!(closed(&b).await, Some(Closed::Cancelled));
}

/// Orders signed after "cancel all" count again. A node that is behind still says the old number: that closes nothing.
#[tokio::test]
async fn a_node_with_an_old_epoch_cancels_nothing() {
    let mut t = town().await;
    let ann = t.users[0].address();
    t.chain.lock().cancel_all(ann);
    let mut o = t.order(0, BUY, YES, 40, 300);
    o.epoch = 1;
    t.server(0).place(o.clone(), t.sign(0, &o)).await.expect("accepted");
    t.server(1).read_history().await.expect("reads");
    t.chain.lock().epoch.insert(ann, 0);
    let view = t.server(1).order_view(order_hash(&o)).await.expect("answers").expect("is there");
    assert_eq!(view.state, "waiting");
    assert_eq!(portfolio(&t.server(1), ann).await.orders.len(), 1);
}

#[tokio::test]
async fn an_event_is_stored_once_and_no_block_is_jumped_over() {
    let mut t = town().await;
    put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 1, BUY, NO, 50, 200).await;
    let all = t.chain.lock().logs.clone();
    let store = new_store().await;
    assert_eq!(store.history_next().await, Ok(0));
    assert_eq!(store.add_events(0, 100, all.clone()).await, Ok(true));
    assert_eq!(store.add_events(90, 120, all.clone()).await, Ok(true));
    assert_eq!(store.market_events(t.id).await.expect("answers").len(), 1);
    // Blocks 121 to 129 would be missing.
    assert_eq!(store.add_events(130, 140, Vec::new()).await, Ok(false));
    assert_eq!(store.history_next().await, Ok(121));
    // A server that read less does not turn it back.
    assert_eq!(store.add_events(50, 60, Vec::new()).await, Ok(true));
    assert_eq!(store.history_next().await, Ok(121));
    let ben = store.wallet_events(t.users[1].address()).await.expect("answers");
    let sums = wallet_sums(&ben, t.users[1].address()).expect("adds up");
    assert_eq!((sums.no.bought, sums.no.paid, sums.no.fees, sums.no_now), (2 * TOKEN, TOKEN, 10_000, 2 * TOKEN));
    assert!(store.wallet_events(EXCHANGE).await.expect("answers").is_empty());
}
