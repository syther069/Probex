//! The numbers of the public Analytics page: every match once, and "not known" instead of a part or a zero.

mod common;

use common::{Fake, START, TOKEN, Town};
use probex_core::{LAUNCH_FEE_BPS, Market, Order, Terms, order_hash};
use probex_server::analytics::AnalyticsView;
use probex_server::chain::{MarketStatus, Outcome};
use probex_server::{MemoryStore, Placed, Service, Store};

const BUY: bool = true;
const YES: bool = true;
const DAY: u64 = 86_400;

fn words(question: &str) -> Terms {
    Terms {
        category: "economics".into(),
        question: question.into(),
        rule: "YES if it rains.".into(),
        if_unclear: "It is cancelled.".into(),
        source_name: "The office".into(),
        source_url: "https://weather.example".into(),
    }
}
async fn put(t: &mut Town, who: usize, buy: bool, yes: bool, cents: u8, hundredths: u128) -> Order {
    let o = t.order(who, buy, yes, cents, hundredths);
    assert_eq!(t.server(0).place(o.clone(), t.sign(who, &o)).await, Ok(Placed::Accepted(order_hash(&o))));
    t.server(0).work().await.expect("works");
    o
}
async fn numbers(s: &Service<MemoryStore, Fake>) -> AnalyticsView {
    s.read_history().await.expect("reads");
    let markets = s.markets_view().await.expect("answers");
    s.analytics_view(&markets).await.expect("answers")
}

#[tokio::test]
async fn an_exchange_without_markets_or_matches_has_known_zeros() {
    let t = Town::new().await;
    let a = numbers(&t.server(1)).await;
    let trading = a.trading.expect("known");
    assert_eq!((trading.volume.as_str(), trading.matches, trading.wallets, trading.fees.as_str()), ("0", 0, 0, "0"));
    assert!(trading.days.is_empty() && trading.markets.is_empty() && a.markets.is_empty());
    assert_eq!(a.settlements.expect("known").len(), 0);
    let money = a.money.expect("read");
    assert_eq!((money.held.as_str(), money.owed.as_str()), ("0", "0"));
}

#[tokio::test]
async fn every_match_counts_once_on_its_day_and_the_money_is_the_contracts() {
    let mut t = Town::new().await;
    t.store.set_terms(t.id, words("Will it rain?")).await.expect("stored");
    put(&mut t, 0, BUY, YES, 55, 200).await;
    put(&mut t, 2, BUY, YES, 50, 200).await;
    // The last second of the UTC day.
    t.chain.lock().now = (START / DAY + 1) * DAY - 1;
    // One order meets two: two matches.
    put(&mut t, 1, BUY, !YES, 60, 300).await;
    // The first second of the next UTC day, and a sale: the price changes hands, not 1 USDC.
    t.chain.lock().now = (START / DAY + 1) * DAY;
    put(&mut t, 0, !BUY, YES, 40, 100).await;
    let s = t.server(1);
    let a = numbers(&s).await;
    let trading = a.trading.as_ref().expect("known");
    assert_eq!((trading.volume.as_str(), trading.matches, trading.wallets), ("3500000", 3, 3));
    assert_eq!(trading.fees, "19000");
    let days: Vec<_> = trading.days.iter().map(|d| (d.day, d.volume.as_str(), d.matches)).collect();
    assert_eq!(days, [(START / DAY * DAY, "3000000", 2), ((START / DAY + 1) * DAY, "500000", 1)]);
    let m = &trading.markets[0];
    assert_eq!((m.id, m.volume.as_str(), m.matches, m.wallets), (t.id, "3500000", 3, 3));
    let money = a.money.as_ref().expect("read");
    assert_eq!((money.locked.as_str(), money.fees.as_str(), money.owed.as_str()), ("3000000", "19000", "3019000"));
    assert_eq!(money.held, money.owed);
    // The fees go to the treasury. They were still taken.
    t.chain.lock().send_fees();
    let a = numbers(&s).await;
    assert_eq!((a.trading.expect("known").fees.as_str(), a.money.expect("read").fees.as_str()), ("19000", "0"));

    // One unit too little is shown as it is.
    t.chain.lock().missing = 1;
    let money = numbers(&s).await.money.expect("read");
    assert_eq!((money.held.as_str(), money.owed.as_str()), ("2999999", "3000000"));
    // The money is there without the history, and the trading is not known without the money it is checked against.
    t.chain.lock().missing = 0;
    t.restart().await;
    let s = t.server(2);
    let a = s.analytics_view(&[]).await.expect("answers");
    assert!(a.money.is_some() && a.trading.is_none() && a.settlements.is_none(), "not read yet");
    t.chain.lock().money_offline = true;
    let a = numbers(&s).await;
    assert!(a.money.is_none() && a.trading.is_none());
}

/// A sale of tokens changes no locked USDC. The fees show when one is missing.
#[tokio::test]
async fn a_missing_match_is_noticed_also_when_it_moved_only_tokens() {
    let mut t = Town::new().await;
    put(&mut t, 0, BUY, YES, 50, 400).await;
    put(&mut t, 1, BUY, !YES, 50, 400).await;
    put(&mut t, 0, !BUY, YES, 50, 200).await;
    put(&mut t, 2, BUY, YES, 50, 200).await;
    let s = t.server(1);
    assert_eq!(numbers(&s).await.trading.expect("known").matches, 2);
    t.restart().await;
    t.chain.lock().logs.pop();
    let a = numbers(&t.server(2)).await;
    assert_eq!(a.money.as_ref().expect("read").locked, "4000000");
    assert!(a.trading.is_none());
}

/// A merge has no fee. The locked USDC shows when one is missing.
#[tokio::test]
async fn a_missing_merge_is_noticed_too() {
    let mut t = Town::new().await;
    put(&mut t, 0, BUY, YES, 50, 400).await;
    put(&mut t, 1, BUY, !YES, 50, 400).await;
    put(&mut t, 1, BUY, YES, 50, 200).await;
    put(&mut t, 0, BUY, !YES, 50, 200).await;
    let ann = t.users[0].address();
    t.chain.lock().merge(t.id, ann, 2 * TOKEN);
    assert!(numbers(&t.server(1)).await.trading.is_some());
    t.restart().await;
    t.chain.lock().logs.pop();
    assert!(numbers(&t.server(2)).await.trading.is_none());
}

#[tokio::test]
async fn a_result_says_when_it_was_proposed_disputed_and_final() {
    let mut t = Town::new().await;
    t.store.set_terms(t.id, words("Will it rain?")).await.expect("stored");
    put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 1, BUY, !YES, 50, 200).await;
    let (close, ben) = (t.market.closeTime, t.users[1].address());
    let s = t.server(1);
    t.chain.lock().now = close + 100;
    t.chain.lock().propose(t.id, Outcome::Yes);
    let found = |a: AnalyticsView| a.settlements.expect("known").into_iter().next().expect("one");
    let one = found(numbers(&s).await);
    assert_eq!(
        (one.market, one.proposed.as_ref().map(|p| (p.outcome, p.at)), one.disputed.is_none()),
        (t.id, Some(("yes", close + 100)), true)
    );
    assert!(one.result.is_none());
    t.chain.lock().now = close + 200;
    t.chain.lock().dispute(t.id, ben, 50 * TOKEN);
    let a = numbers(&s).await;
    let money = a.money.expect("read");
    assert_eq!((money.bonds.as_str(), a.trading.is_some()), ("50000000", true));
    assert_eq!((money.owed.as_str(), money.held.as_str()), ("52010000", "52010000"));
    t.chain.lock().now = close + 300;
    t.chain.lock().finalize(t.id, Outcome::No, 0);
    let a = numbers(&s).await;
    let one = found(a);
    assert_eq!(one.disputed.expect("was").at, close + 200);
    let result = one.result.expect("final");
    assert_eq!((result.outcome, result.at), ("no", close + 300));
    assert!(!result.tx.is_zero());
}

/// A lost bond joins the fees of the contract. It is not a fee anybody paid for a trade.
#[tokio::test]
async fn a_lost_bond_is_no_trading_fee() {
    let mut t = Town::new().await;
    put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 1, BUY, !YES, 50, 200).await;
    let ben = t.users[1].address();
    {
        let mut w = t.chain.lock();
        w.propose(t.id, Outcome::Yes);
        w.dispute(t.id, ben, 50 * TOKEN);
        w.finalize(t.id, Outcome::Yes, 50 * TOKEN);
    }
    let a = numbers(&t.server(1)).await;
    assert_eq!((a.trading.expect("known").fees.as_str(), a.money.expect("read").fees.as_str()), ("10000", "50010000"));
}

/// The contract says a result is final and the events do not have it yet: then nothing is said about disputes.
#[tokio::test]
async fn a_result_the_events_do_not_have_yet_makes_the_settlements_unknown() {
    let t = Town::new().await;
    t.store.set_terms(t.id, words("Will it rain?")).await.expect("stored");
    t.chain.lock().status.insert(t.id, MarketStatus::Final(Outcome::Yes));
    let a = numbers(&t.server(1)).await;
    assert!(a.trading.is_some() && a.settlements.is_none());
}

/// Its trades happened, so they count. Without words it cannot be named.
#[tokio::test]
async fn a_market_that_is_not_on_the_list_counts_in_the_total_only() {
    let mut t = Town::new().await;
    put(&mut t, 0, BUY, YES, 50, 200).await;
    put(&mut t, 1, BUY, !YES, 50, 200).await;
    let other = Market { termsHash: words("Another?").hash(), feeBps: LAUNCH_FEE_BPS, ..t.market.clone() };
    let id = t.server(0).add_market(other).await.expect("stored");
    t.store.set_terms(id, words("Another?")).await.expect("stored");
    let trading = numbers(&t.server(1)).await.trading.expect("known");
    assert_eq!((trading.volume.as_str(), trading.markets.len(), trading.other_markets), ("2000000", 0, 1));
}
