//! What only the owner's console asks for: the plan for giving a market something to trade against, a market of our test network
//! as a market for this one, and who did what. Nothing here signs, sends or stores anything.

use std::collections::BTreeMap;

use alloy::primitives::{Address, B256};
use probex_core::{LOT, cost, fee_of};
use serde::Serialize;

use crate::analytics::outcome_code;
use crate::chain::Chain;
use crate::history::{Event, What, trade_of};
use crate::listing::ListError;
use crate::seed::Entry;
use crate::service::{MAX_MAKERS, MAX_OPEN_ORDERS, MIN_BUY, Service, WorkError};
use crate::store::{Closed, Record, Store};
use crate::views::closed_code;

const DAY: u64 = 86_400;
/// How many orders and how many lines one answer has at most, the newest ones.
pub const MOST_ROWS: usize = 500;

// ------------------------------------------------------------------------------------------------- funding a market

/// One order to sign: a buy of YES or of NO that waits for somebody.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedOrder {
    pub yes: bool,
    pub price_cents: u8,
    /// Tokens, as text like every amount.
    pub amount: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FundPlan {
    pub orders: Vec<PlannedOrder>,
    pub yes_cents: u8,
    pub no_cents: u8,
    /// Tokens on each side.
    pub tokens: String,
    /// What the orders pay when all of them are filled.
    pub cost: String,
    /// The most the exchange can take for them, with the highest fee. The wallet must have and allow this much.
    pub need: String,
    /// USDC of bets that still fits into this market and into all markets together, by the limits of the contract.
    pub room: String,
    /// The orders could make more bets than fit. The rest waits, and its USDC stays in the wallet.
    pub more_than_fits: bool,
}

/// YES or NO, the price in cents, and the tokens.
pub type Planned = (bool, u8, u128);

/// The same amount of YES and of NO, `gap` cents cheaper together than the 1 USDC that a pair pays. A wallet never meets itself:
/// the two prices together are always less than 100 cents.
pub fn fund_orders(usdc: u128, yes_middle: u8, gap: u8, order_limit: u128) -> Result<(u8, u8, Vec<Planned>), &'static str> {
    if !(2..=20).contains(&gap) || !gap.is_multiple_of(2) {
        return Err("bad_gap");
    }
    let half = gap / 2;
    // Both sides need at least one cent.
    if yes_middle <= half || yes_middle >= 100 - half {
        return Err("bad_price");
    }
    let (yes, no) = (yes_middle - half, 100 - yes_middle - half);
    let tokens = usdc.checked_mul(100).ok_or("bad_amount")? / u128::from(yes + no) / LOT * LOT;
    let mut orders = Vec::new();
    for (side, cents) in [(true, yes), (false, no)] {
        if cost(tokens, cents) < MIN_BUY {
            return Err("fund_too_small");
        }
        let most = order_limit / u128::from(cents) * 100 / LOT * LOT;
        if most == 0 {
            return Err("order_limit");
        }
        let count = tokens.div_ceil(most);
        if count > MAX_OPEN_ORDERS as u128 {
            return Err("too_many_orders");
        }
        // Equal parts, so none is too small. What does not divide goes to the first ones, one step each.
        let (each, rest) = (tokens / LOT / count, tokens / LOT % count);
        orders.extend((0..count).map(|i| (side, cents, (each + u128::from(i < rest)) * LOT)));
    }
    Ok((yes, no, orders))
}

impl<S: Store, C: Chain> Service<S, C> {
    /// The orders that give a market something to trade against. Only for the wallet that proposes results, which Arc is asked.
    pub async fn fund_plan(&self, wallet: Address, id: B256, usdc: u128, yes: u8, gap: u8) -> Result<FundPlan, ListError> {
        if !self.chain.is_proposer(wallet).await? {
            return Err(ListError::NotProposer);
        }
        let market = self.market_view(id).await.map_err(|_| ListError::Busy)?.ok_or(ListError::Bad("unknown_market"))?;
        if market.paused {
            return Err(ListError::Bad("paused"));
        }
        if !market.trading {
            return Err(ListError::Bad("trading_ended"));
        }
        let limits = self.chain.limits().await?;
        let (yes_cents, no_cents, orders) = fund_orders(usdc, yes, gap, limits.order).map_err(ListError::Bad)?;
        let waiting = self.store.wallet_orders(wallet, u64::MAX).await?.iter().filter(|r| r.closed.is_none()).count();
        if waiting + orders.len() > MAX_OPEN_ORDERS {
            return Err(ListError::Bad("too_many_orders"));
        }
        let price: u128 = orders.iter().map(|(_, cents, amount)| cost(*amount, *cents)).sum();
        // The fee and its rounding, as the server counts it for each order (`most_it_takes`).
        let need: u128 = orders
            .iter()
            .map(|(_, cents, amount)| {
                let usdc = cost(*amount, *cents);
                usdc + fee_of(usdc, market.fee_bps) + (amount / LOT).min(MAX_MAKERS as u128)
            })
            .sum();
        let locked: u128 = market.locked.parse().unwrap_or(u128::MAX);
        let room = limits.market.saturating_sub(locked).min(limits.total.saturating_sub(limits.total_locked));
        let all: u128 = orders.iter().map(|o| o.2).sum();
        Ok(FundPlan {
            tokens: (all / 2).to_string(),
            orders: orders
                .into_iter()
                .map(|(yes, price_cents, amount)| PlannedOrder { yes, price_cents, amount: amount.to_string() })
                .collect(),
            yes_cents,
            no_cents,
            cost: price.to_string(),
            need: need.to_string(),
            room: room.to_string(),
            more_than_fits: all > room,
        })
    }

    // --------------------------------------------------------------------------------------------- a market of the test network

    /// The same question for this network. The words stay as they are; the times follow the rules of this contract.
    pub async fn copy_market(&self, from: CopyFrom) -> Result<Copied, WorkError> {
        Ok(copied(from, self.chain.now().await?))
    }

    // --------------------------------------------------------------------------------------------- who did what

    /// Every wallet, the newest orders and the newest events, from the list here and from what was read from Arc.
    pub async fn activity(&self) -> Result<Activity, WorkError> {
        let mut orders = self.store.newest_orders(MOST_ROWS + 1).await?;
        let all_orders = orders.len() <= MOST_ROWS;
        orders.truncate(MOST_ROWS);
        let events = self.store.events().await?;
        let mut wallets: BTreeMap<Address, WalletRow> = BTreeMap::new();
        for r in &orders {
            let w = seen(&mut wallets, r.order.wallet, r.placed_at);
            w.orders += 1;
            w.waiting += usize::from(r.closed.is_none());
        }
        let mut lines = Vec::new();
        for e in &events {
            lines.extend(lines_of(e));
            for line in lines_of(e) {
                let Some(wallet) = line.wallet else { continue };
                let w = seen(&mut wallets, wallet, e.at);
                let usdc: u128 = line.usdc.as_deref().and_then(|v| v.parse().ok()).unwrap_or(0);
                match (line.kind, line.buys) {
                    ("matched", Some(true)) => w.bought += usdc,
                    ("matched", _) => w.sold += usdc,
                    ("paid_out", _) => w.paid_out += usdc,
                    _ => {}
                }
                w.matches += usize::from(line.kind == "matched");
                w.fees += line.fee.as_deref().and_then(|v| v.parse().ok()).unwrap_or(0);
            }
        }
        let all_events = lines.len() <= MOST_ROWS;
        lines.reverse();
        lines.truncate(MOST_ROWS);
        let mut wallets: Vec<WalletRow> = wallets.into_values().collect();
        wallets.sort_by_key(|w| std::cmp::Reverse(w.last_at));
        Ok(Activity {
            wallets: wallets.iter().map(WalletRow::view).collect(),
            orders: orders.iter().map(order_row).collect(),
            lines,
            all_orders,
            all_events,
            known: self.history_known(),
            now: self.chain.now().await?,
        })
    }
}

/// A market of the test network, as our site keeps it. What it does not have is empty.
#[derive(Clone, Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CopyFrom {
    pub category: String,
    pub question: String,
    #[serde(default)]
    pub rule: String,
    #[serde(default)]
    pub if_unclear: String,
    #[serde(default)]
    pub source_name: String,
    #[serde(default)]
    pub source_url: String,
    /// Missing: trading goes on until the close.
    #[serde(default)]
    pub trading_ends: Option<u64>,
    pub close_time: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Copied {
    pub market: CopiedMarket,
    /// Empty texts that the owner has to write, by their names in `market`.
    pub missing: Vec<&'static str>,
    /// Trading there has ended, so this market cannot be added with these times.
    pub ended: bool,
    /// Nothing is missing and the exchange would take it as it is.
    pub ready: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopiedMarket {
    pub category: String,
    pub question: String,
    pub rule: String,
    pub if_unclear: String,
    pub source_name: String,
    pub source_url: String,
    pub trading_ends: u64,
    pub close_time: u64,
    pub cancel_time: u64,
    pub dispute_window: u64,
    pub bond: String,
}

/// One line without a space at its ends, as the terms need it.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn copied(from: CopyFrom, now: u64) -> Copied {
    // The form of the console knows minutes. Trading never ends later than there, and the result is never looked up earlier.
    let close_time = from.close_time.div_ceil(60) * 60;
    let trading_ends = (from.trading_ends.unwrap_or(from.close_time).min(from.close_time) / 60) * 60;
    let category = from.category.trim().to_lowercase();
    let entry = Entry {
        // The one old name that is a part of ours.
        category: if category == "football" { "sports".to_owned() } else { category },
        question: one_line(&from.question),
        rule: one_line(&from.rule),
        if_unclear: one_line(&from.if_unclear),
        source_name: one_line(&from.source_name),
        source_url: from.source_url.trim().to_owned(),
        trading_ends,
        close_time,
        // A week to propose, as on the test network: some markets close days before their result is known. Then a day to dispute
        // and two days for a ruling.
        cancel_time: close_time + 10 * DAY,
        dispute_window: DAY,
        bond: 50_000_000,
    };
    let texts = [
        ("question", &entry.question),
        ("rule", &entry.rule),
        ("ifUnclear", &entry.if_unclear),
        ("sourceName", &entry.source_name),
        ("sourceUrl", &entry.source_url),
    ];
    let missing: Vec<_> = texts.iter().filter(|(_, text)| text.is_empty()).map(|(name, _)| *name).collect();
    let ended = trading_ends <= now;
    let market = CopiedMarket {
        category: entry.category.clone(),
        question: entry.question.clone(),
        rule: entry.rule.clone(),
        if_unclear: entry.if_unclear.clone(),
        source_name: entry.source_name.clone(),
        source_url: entry.source_url.clone(),
        trading_ends,
        close_time,
        cancel_time: entry.cancel_time,
        dispute_window: entry.dispute_window,
        bond: entry.bond.to_string(),
    };
    let ready = !ended && entry.build(now).is_ok();
    Copied { market, missing, ended, ready }
}

// ------------------------------------------------------------------------------------------------- the rows

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    /// The one that did something last comes first.
    pub wallets: Vec<WalletRowView>,
    /// Newest first.
    pub orders: Vec<OrderRow>,
    /// Newest first. A match is two lines, one for each wallet.
    pub lines: Vec<ActivityLine>,
    /// Older ones are left out when this is false. The numbers of the wallets then count only the orders that are here.
    pub all_orders: bool,
    pub all_events: bool,
    /// Every event of the contract was read.
    pub known: bool,
    pub now: u64,
}

struct WalletRow {
    wallet: Address,
    first_at: u64,
    last_at: u64,
    orders: usize,
    waiting: usize,
    matches: usize,
    bought: u128,
    sold: u128,
    fees: u128,
    paid_out: u128,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WalletRowView {
    pub wallet: Address,
    pub first_at: u64,
    pub last_at: u64,
    pub orders: usize,
    pub waiting: usize,
    pub matches: usize,
    /// USDC without the fees.
    pub bought: String,
    pub sold: String,
    pub fees: String,
    pub paid_out: String,
}

impl WalletRow {
    fn view(&self) -> WalletRowView {
        WalletRowView {
            wallet: self.wallet,
            first_at: self.first_at,
            last_at: self.last_at,
            orders: self.orders,
            waiting: self.waiting,
            matches: self.matches,
            bought: self.bought.to_string(),
            sold: self.sold.to_string(),
            fees: self.fees.to_string(),
            paid_out: self.paid_out.to_string(),
        }
    }
}

fn seen(wallets: &mut BTreeMap<Address, WalletRow>, wallet: Address, at: u64) -> &mut WalletRow {
    let w = wallets.entry(wallet).or_insert(WalletRow {
        wallet,
        first_at: at,
        last_at: at,
        orders: 0,
        waiting: 0,
        matches: 0,
        bought: 0,
        sold: 0,
        fees: 0,
        paid_out: 0,
    });
    w.first_at = w.first_at.min(at);
    w.last_at = w.last_at.max(at);
    w
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderRow {
    pub hash: B256,
    pub market: B256,
    pub wallet: Address,
    pub buy: bool,
    pub yes: bool,
    pub price_cents: u8,
    pub amount: String,
    pub filled: String,
    /// `waiting`, `done` or `closed`.
    pub state: &'static str,
    pub reason: Option<&'static str>,
    pub placed_at: u64,
    pub expiry: u64,
}

fn order_row(r: &Record) -> OrderRow {
    let (state, reason) = match r.closed {
        None => ("waiting", None),
        Some(Closed::Filled) => ("done", None),
        Some(why) => ("closed", Some(closed_code(why))),
    };
    OrderRow {
        hash: r.hash,
        market: r.order.marketId,
        wallet: r.order.wallet,
        buy: r.order.buy,
        yes: r.order.yes,
        price_cents: r.order.priceCents,
        amount: r.order.amount.to_string(),
        filled: r.filled.to_string(),
        state,
        reason,
        placed_at: r.placed_at,
        expiry: r.order.expiry,
    }
}

/// One event of the contract, for one wallet when it is about one.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityLine {
    pub kind: &'static str,
    pub at: u64,
    pub tx: B256,
    pub market: Option<B256>,
    pub wallet: Option<Address>,
    /// The wallet on the other side of a match.
    pub other: Option<Address>,
    pub buys: Option<bool>,
    pub yes: Option<bool>,
    pub cents: Option<u8>,
    pub tokens: Option<String>,
    /// Without the fee.
    pub usdc: Option<String>,
    pub fee: Option<String>,
    pub outcome: Option<&'static str>,
}

fn lines_of(e: &Event) -> Vec<ActivityLine> {
    let line = |kind| ActivityLine { kind, at: e.at, tx: e.tx, ..ActivityLine::default() };
    let usdc = |kind, wallet, usdc: &u128| ActivityLine { wallet, usdc: Some(usdc.to_string()), ..line(kind) };
    match &e.what {
        What::Matched(m) => [(m.maker, m.taker), (m.taker, m.maker)]
            .into_iter()
            .filter_map(|(wallet, other)| {
                let t = trade_of(m, wallet)?;
                Some(ActivityLine {
                    market: Some(m.market),
                    wallet: Some(wallet),
                    other: Some(other),
                    buys: Some(t.buys),
                    yes: Some(t.yes),
                    cents: Some(t.cents),
                    tokens: Some(m.amount.to_string()),
                    usdc: Some(t.usdc.to_string()),
                    fee: Some(t.fee.to_string()),
                    ..line("matched")
                })
            })
            .collect(),
        What::Merged { market, wallet, amount } => vec![ActivityLine {
            market: Some(*market),
            tokens: Some(amount.to_string()),
            ..usdc("merged", Some(*wallet), amount)
        }],
        What::PaidOut { market, wallet, yes, no, usdc: paid } => vec![ActivityLine {
            market: Some(*market),
            tokens: Some((yes + no).to_string()),
            ..usdc("paid_out", Some(*wallet), paid)
        }],
        What::Held { wallet, usdc: kept } => vec![usdc("held", Some(*wallet), kept)],
        What::Sent { wallet, usdc: sent } => vec![usdc("sent", Some(*wallet), sent)],
        What::Proposed { market, outcome } => {
            vec![ActivityLine { market: Some(*market), outcome: Some(outcome_code(*outcome)), ..line("proposed") }]
        }
        What::Disputed { market } => vec![ActivityLine { market: Some(*market), ..line("disputed") }],
        What::Final { market, outcome } => {
            vec![ActivityLine { market: Some(*market), outcome: Some(outcome_code(*outcome)), ..line("final") }]
        }
        What::BondLost { usdc: lost } => vec![usdc("bond_lost", None, lost)],
        What::FeesSent { usdc: sent } => vec![usdc("fees_sent", None, sent)],
        What::Cancelled { .. } | What::AllCancelled { .. } => Vec::new(),
    }
}
