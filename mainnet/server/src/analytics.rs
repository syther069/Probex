//! The numbers of the public Analytics page: what was traded, what the contract holds and owes, and how markets were settled.
//!
//! The totals are given only when the events add up to the contract in two ways: the USDC locked in all markets, and the fees
//! it owes. Every match pays a fee of one unit at least, so no missing match can hide in both.

use std::collections::{BTreeMap, HashSet};

use alloy::primitives::{Address, B256};
use serde::Serialize;

use crate::chain::{Chain, MoneyNow, Outcome};
use crate::history::{Event, What, market_sums};
use crate::service::{Service, WorkError};
use crate::store::Store;
use crate::views::MarketView;

const DAY: u64 = 86_400;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyticsView {
    pub markets: Vec<MarketView>,
    /// Missing while the history is not known.
    pub trading: Option<TradingView>,
    /// Missing when the contract could not be read.
    pub money: Option<MoneyView>,
    /// Every market with a proposed or a final result, the newest first. Missing while the history is not known.
    pub settlements: Option<Vec<SettlementView>>,
    /// Arc's time.
    pub now: u64,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TradingView {
    /// USDC that changed hands: 1 for each pair made or ended, the price for a sale of tokens.
    pub volume: String,
    /// Waiting orders that were filled, in part or whole. One newer order can meet several.
    pub matches: usize,
    pub wallets: usize,
    /// Everything newer orders paid as the fee so far.
    pub fees: String,
    /// Days with matches, oldest first.
    pub days: Vec<DayView>,
    /// Markets with matches, the most traded first.
    pub markets: Vec<TradedView>,
    /// Markets with matches that this list has no words for. They are in the totals.
    pub other_markets: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct DayView {
    /// The first second of the day in UTC.
    pub day: u64,
    pub volume: String,
    pub matches: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct TradedView {
    pub id: B256,
    pub volume: String,
    pub matches: usize,
    pub wallets: usize,
}

/// The USDC of the contract, read at one block.
#[derive(Clone, Debug, Serialize)]
pub struct MoneyView {
    pub held: String,
    /// The four parts below together. It must never be more than `held`.
    pub owed: String,
    pub locked: String,
    pub bonds: String,
    /// Payments that USDC refused.
    pub kept: String,
    /// Fees and lost bonds that were not sent to the treasury yet.
    pub fees: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct SettlementView {
    pub market: B256,
    /// Missing when nobody proposed a result and the market was cancelled.
    pub proposed: Option<ResultView>,
    pub disputed: Option<MomentView>,
    /// The final result.
    pub result: Option<ResultView>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ResultView {
    /// `yes`, `no` or `cancelled`.
    pub outcome: &'static str,
    pub at: u64,
    pub tx: B256,
}

#[derive(Clone, Debug, Serialize)]
pub struct MomentView {
    pub at: u64,
    pub tx: B256,
}

pub fn outcome_code(o: Outcome) -> &'static str {
    match o {
        Outcome::Yes => "yes",
        Outcome::No => "no",
        Outcome::Cancelled => "cancelled",
    }
}

#[derive(Default)]
struct Count {
    volume: u128,
    matches: usize,
    wallets: HashSet<Address>,
}

/// `None` when the events are not all of them.
fn trading(events: &[Event], money: &MoneyNow, listed: &HashSet<B256>) -> Option<TradingView> {
    let mut all = Count::default();
    let mut days: BTreeMap<u64, Count> = BTreeMap::new();
    let mut markets: BTreeMap<B256, Count> = BTreeMap::new();
    let (mut taken, mut lost, mut sent) = (0u128, 0u128, 0u128);
    for e in events {
        match &e.what {
            What::Matched(m) => {
                taken += m.fee;
                for count in [&mut all, days.entry(e.at / DAY * DAY).or_default(), markets.entry(m.market).or_default()] {
                    count.volume += m.volume();
                    count.matches += 1;
                    count.wallets.extend([m.maker, m.taker]);
                }
            }
            What::BondLost { usdc } => lost += usdc,
            What::FeesSent { usdc } => sent += usdc,
            _ => {}
        }
    }
    if market_sums(events)?.locked != money.locked || (taken + lost).checked_sub(sent)? != money.fees {
        return None;
    }
    let other_markets = markets.keys().filter(|id| !listed.contains(*id)).count();
    let mut markets: Vec<_> = markets.into_iter().filter(|(id, _)| listed.contains(id)).collect();
    markets.sort_by_key(|(_, count)| std::cmp::Reverse(count.volume));
    let row =
        |(id, c): (B256, Count)| TradedView { id, volume: c.volume.to_string(), matches: c.matches, wallets: c.wallets.len() };
    Some(TradingView {
        volume: all.volume.to_string(),
        matches: all.matches,
        wallets: all.wallets.len(),
        fees: taken.to_string(),
        days: days.into_iter().map(|(day, c)| DayView { day, volume: c.volume.to_string(), matches: c.matches }).collect(),
        markets: markets.into_iter().map(row).collect(),
        other_markets,
    })
}

/// `None` when the contract is further than the events in one of the markets.
fn settlements(events: &[Event], markets: &[MarketView]) -> Option<Vec<SettlementView>> {
    let mut found: BTreeMap<B256, (SettlementView, u64)> = BTreeMap::new();
    for e in events {
        let (What::Proposed { market, .. } | What::Disputed { market } | What::Final { market, .. }) = e.what else { continue };
        let empty = SettlementView { market, proposed: None, disputed: None, result: None };
        let (one, last) = found.entry(market).or_insert((empty, 0));
        *last = e.at;
        match e.what {
            What::Proposed { outcome, .. } => {
                one.proposed = Some(ResultView { outcome: outcome_code(outcome), at: e.at, tx: e.tx })
            }
            What::Final { outcome, .. } => one.result = Some(ResultView { outcome: outcome_code(outcome), at: e.at, tx: e.tx }),
            _ => one.disputed = Some(MomentView { at: e.at, tx: e.tx }),
        }
    }
    let agrees = markets.iter().all(|m| {
        let one = found.get(&m.id).map(|(one, _)| one);
        match m.status {
            "final" => one.and_then(|o| o.result.as_ref()).map(|r| r.outcome) == m.outcome,
            "settling" => one.is_some_and(|o| o.proposed.is_some() && o.result.is_none()),
            _ => one.is_none(),
        }
    });
    let mut out: Vec<_> = found.into_values().collect();
    out.sort_by_key(|(_, last)| std::cmp::Reverse(*last));
    agrees.then(|| out.into_iter().map(|(one, _)| one).collect())
}

impl<S: Store, C: Chain> Service<S, C> {
    /// `markets` is the list of `markets_view`.
    pub async fn analytics_view(&self, markets: &[MarketView]) -> Result<AnalyticsView, WorkError> {
        // The page has other things to say when only this cannot be read.
        let money = self.chain.money().await.ok();
        let events = if self.history_known() { Some(self.store.events().await?) } else { None };
        let listed = markets.iter().map(|m| m.id).collect();
        Ok(AnalyticsView {
            markets: markets.to_vec(),
            trading: events.as_deref().zip(money.as_ref()).and_then(|(events, money)| trading(events, money, &listed)),
            settlements: events.as_deref().and_then(|events| settlements(events, markets)),
            money: money.map(|m| MoneyView {
                held: m.held.to_string(),
                owed: m.owed().to_string(),
                locked: m.locked.to_string(),
                bonds: m.bonds.to_string(),
                kept: m.kept.to_string(),
                fees: m.fees.to_string(),
            }),
            now: self.chain.now().await?,
        })
    }
}
