//! What the pages show, worked out from the order list and from Arc. Amounts are text, because whole numbers of this size do
//! not survive in every JSON reader.

use std::collections::BTreeMap;

use alloy::primitives::{Address, B256};
use probex_core::{LAUNCH_FEE_BPS, LOT, Market};
use serde::Serialize;

use crate::analytics::outcome_code;
use crate::chain::{Chain, MarketNow, MarketStatus, Tokens};
use crate::history::{Event, SideSums, WalletSums, What, market_sums, trade_of, wallet_sums};
use crate::service::{MAX_BUYS_A_DAY, MAX_OPEN_ORDERS, MIN_BUY, Service, WorkError, day_before, most_it_takes};
use crate::store::{Closed, Job, Pending, Record, Store};

type Answer<T> = Result<T, WorkError>;

/// Everything a page needs to build an order.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RulesView {
    pub chain_id: u64,
    pub exchange: Address,
    pub usdc: Address,
    pub lot: String,
    /// The fee of new markets. Each market says its own.
    pub launch_fee_bps: u16,
    pub min_buy: String,
    pub max_buys_a_day: String,
    pub max_open_orders: usize,
    /// The most USDC one order can be for, from the contract.
    pub order_limit: String,
    /// Arc's time.
    pub now: u64,
}

/// For the owner's console. Nothing here is asked of Arc, so it answers while Arc does not.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthView {
    pub chain_id: u64,
    pub exchange: Address,
    /// The wallet that needs USDC for Arc's fees.
    pub operator: Address,
    /// Seconds since every event was read. Null when that never happened since the start.
    pub history_age: Option<u64>,
    /// Whether this server takes requests that add or hide a market.
    pub market_requests: bool,
    /// How many wallets may trade. Null: everyone.
    pub trading_wallets: Option<usize>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Level {
    pub cents: u8,
    pub amount: String,
}

/// Waiting orders as orders for YES. A buy of NO at 40 is a sale of YES at 60.
#[derive(Clone, Debug, Serialize)]
pub struct Book {
    /// Somebody would buy YES at this price. Highest first.
    pub bids: Vec<Level>,
    /// YES can be bought at this price. Lowest first.
    pub asks: Vec<Level>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LastMatch {
    pub yes_cents: u8,
    pub at: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketView {
    pub id: B256,
    pub category: String,
    pub question: String,
    pub rule: String,
    pub if_unclear: String,
    pub source_name: String,
    pub source_url: String,
    /// The exact text behind `termsHash`.
    pub terms_text: String,
    pub terms_hash: B256,
    pub trading_ends: u64,
    pub close_time: u64,
    pub cancel_time: u64,
    pub dispute_window: u64,
    pub bond: String,
    pub fee_bps: u16,
    /// `new` (no match yet), `open`, `settling` or `final`.
    pub status: &'static str,
    /// `yes`, `no` or `cancelled` once it is final.
    pub outcome: Option<&'static str>,
    pub paused: bool,
    /// Whether an order can be placed and matched now.
    pub trading: bool,
    /// USDC the contract holds for this market.
    pub locked: String,
    pub book: Book,
    /// Missing when there was none, and while the history is not known.
    pub last_match: Option<LastMatch>,
    /// USDC that changed hands. Missing while the history is not known.
    pub volume: Option<String>,
    pub now: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FillView {
    pub amount: String,
    pub cents: u8,
    /// What this wallet paid or got, without the fee.
    pub usdc: String,
    pub fee: String,
    pub at: u64,
    pub tx: B256,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderView {
    pub hash: B256,
    pub market: B256,
    pub wallet: Address,
    pub buy: bool,
    pub yes: bool,
    pub price_cents: u8,
    pub amount: String,
    /// What Arc has confirmed.
    pub filled: String,
    /// `waiting`, `matched` (written down, not sent), `sent` (on its way to Arc), `done` (completely filled) or `closed`.
    pub state: &'static str,
    /// Why it is closed.
    pub reason: Option<&'static str>,
    pub placed_at: u64,
    pub expiry: u64,
    /// The rest of what was signed. With it the wallet can cancel the order on Arc without us.
    pub max_fee_bps: u16,
    pub epoch: String,
    pub salt: String,
    /// The matches this server has read from Arc. Together less than `filled` while one is missing.
    pub fills: Vec<FillView>,
}

/// One wallet in one market.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WalletView {
    pub wallet: Address,
    /// Goes into every order.
    pub epoch: String,
    pub usdc: String,
    /// What the wallet allows the exchange to take.
    pub approved: String,
    /// What all its open buys can take, fees included.
    pub needed: String,
    pub bought_today: String,
    pub open_orders: usize,
    pub yes: String,
    pub no: String,
    pub yes_offered: String,
    pub no_offered: String,
    /// Its orders in this market, newest first.
    pub orders: Vec<OrderView>,
}

/// One side of a market for one wallet. USDC is without the fees, as in every match.
#[derive(Clone, Debug, Serialize)]
pub struct SideView {
    pub bought: String,
    pub paid: String,
    pub sold: String,
    pub got: String,
    /// For its buys and its sales.
    pub fees: String,
}

/// One thing that happened to a wallet in a market.
#[derive(Clone, Debug, Serialize)]
pub struct LineView {
    /// `buy`, `sell`, `merge` or `payout`.
    pub kind: &'static str,
    /// YES and NO tokens that came (`buy`) or went.
    pub yes: String,
    pub no: String,
    /// The price of a match, for the side that was traded.
    pub cents: Option<u8>,
    /// USDC the wallet paid (`buy`) or got, without the fee.
    pub usdc: String,
    pub fee: String,
    /// A payout that USDC refused and that the contract still keeps for the wallet.
    pub held: bool,
    pub at: u64,
    pub tx: B256,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryView {
    pub yes: SideView,
    pub no: SideView,
    pub merged: String,
    pub paid_out: String,
    /// Oldest first, the newest ones when there are many. The sums above are over all of them.
    pub lines: Vec<LineView>,
    /// How many older lines are left out.
    pub older: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct HoldingView {
    pub market: MarketView,
    /// Tokens now, from the contract.
    pub yes: String,
    pub no: String,
    /// Missing while the events do not explain the tokens.
    pub history: Option<HistoryView>,
}

/// Everything about one wallet.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortfolioView {
    pub wallet: Address,
    pub usdc: String,
    /// What its open buys can take, fees included.
    pub needed: String,
    /// USDC the contract keeps because USDC refused a payment. `sendUnpaid` on the exchange sends it.
    pub held: String,
    /// Whether every history below is known, and no market is missing.
    pub complete: bool,
    /// Its open orders in every market, newest first.
    pub orders: Vec<OrderView>,
    /// Every market it ever traded in or has an open order in, the newest trade first.
    pub markets: Vec<HoldingView>,
    /// Markets it traded in that this list has no words for.
    pub other_markets: Vec<B256>,
    pub now: u64,
}

/// The newest orders of a wallet that one answer has.
const MOST_ORDERS: usize = 30;
/// The newest lines of a wallet in one market.
const MOST_LINES: usize = 100;

fn status(s: MarketStatus) -> (&'static str, Option<&'static str>) {
    match s {
        MarketStatus::New => ("new", None),
        MarketStatus::Open => ("open", None),
        MarketStatus::Settling => ("settling", None),
        MarketStatus::Final(outcome) => ("final", Some(outcome_code(outcome))),
    }
}

/// The words the pages know for a closed order.
pub fn closed_code(why: Closed) -> &'static str {
    match why {
        Closed::Filled => "filled",
        Closed::Cancelled => "cancelled",
        Closed::Expired => "expired",
        Closed::Skipped => "skipped",
        Closed::Refused(r) => refusal_code(r),
    }
}

pub fn refusal_code(r: probex_core::Refusal) -> &'static str {
    use probex_core::Refusal as R;
    match r {
        R::WrongMarket => "wrong_market",
        R::BadAmount => "bad_amount",
        R::BadPrice => "bad_price",
        R::TooLarge => "too_large",
        R::Expired => "expired",
        R::Cancelled => "cancelled",
        R::Filled => "filled",
        R::FeeTooHigh => "fee_too_high",
        R::SameWallet => "same_wallet",
        R::NoCross => "no_match",
        R::Limit => "market_limit",
        R::NoTokens => "not_enough_tokens",
        R::BadSignature => "bad_signature",
        R::NoUsdc => "not_enough_usdc",
    }
}

fn book(open: &[Record], now: u64) -> Book {
    let (mut bids, mut asks) = (BTreeMap::<u8, u128>::new(), BTreeMap::<u8, u128>::new());
    for r in open.iter().filter(|r| now < r.order.expiry && r.left() > 0) {
        let o = &r.order;
        let yes_cents = if o.yes { o.priceCents } else { 100 - o.priceCents };
        *(if o.buy == o.yes { &mut bids } else { &mut asks }).entry(yes_cents).or_default() += r.left();
    }
    let level = |(cents, amount): (u8, u128)| Level { cents, amount: amount.to_string() };
    Book { bids: bids.into_iter().rev().map(level).collect(), asks: asks.into_iter().map(level).collect() }
}

fn order_view(r: &Record, pending: Option<&Pending>, events: &[Event]) -> OrderView {
    let on_its_way = pending
        .filter(|p| matches!(&p.job, Job::Match { taker, makers, .. } if *taker == r.hash || makers.contains(&r.hash)))
        .map(|p| if p.released { "sent" } else { "matched" });
    let (state, reason) = match (on_its_way, r.closed) {
        (Some(state), _) => (state, None),
        (None, None) => ("waiting", None),
        (None, Some(Closed::Filled)) => ("done", None),
        (None, Some(why)) => ("closed", Some(closed_code(why))),
    };
    let fills = events.iter().filter_map(|e| {
        let What::Matched(m) = &e.what else { return None };
        if m.maker_order != r.hash && m.taker_order != r.hash {
            return None;
        }
        let t = trade_of(m, r.order.wallet)?;
        Some(FillView {
            amount: m.amount.to_string(),
            cents: t.cents,
            usdc: t.usdc.to_string(),
            fee: t.fee.to_string(),
            at: e.at,
            tx: e.tx,
        })
    });
    OrderView {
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
        max_fee_bps: r.order.maxFeeBps,
        epoch: r.order.epoch.to_string(),
        salt: r.order.salt.to_string(),
        fills: fills.collect(),
    }
}

fn side_view(s: &SideSums) -> SideView {
    SideView {
        bought: s.bought.to_string(),
        paid: s.paid.to_string(),
        sold: s.sold.to_string(),
        got: s.got.to_string(),
        fees: s.fees.to_string(),
    }
}

/// `mine` are all events of the wallet, `events` those of one market.
fn history_view(sums: &WalletSums, events: &[Event], mine: &[Event], wallet: Address) -> HistoryView {
    let last_sent = mine.iter().rfind(|e| matches!(e.what, What::Sent { .. })).map(|e| (e.block, e.index));
    let line = |e: &Event| {
        let empty = LineView {
            kind: "",
            yes: "0".to_owned(),
            no: "0".to_owned(),
            cents: None,
            usdc: "0".to_owned(),
            fee: "0".to_owned(),
            held: false,
            at: e.at,
            tx: e.tx,
        };
        match &e.what {
            What::Matched(m) => {
                let t = trade_of(m, wallet)?;
                let (yes, no) = if t.yes { (m.amount, 0) } else { (0, m.amount) };
                Some(LineView {
                    kind: if t.buys { "buy" } else { "sell" },
                    yes: yes.to_string(),
                    no: no.to_string(),
                    cents: Some(t.cents),
                    usdc: t.usdc.to_string(),
                    fee: t.fee.to_string(),
                    ..empty
                })
            }
            What::Merged { amount, .. } => {
                let amount = amount.to_string();
                Some(LineView { kind: "merge", yes: amount.clone(), no: amount.clone(), usdc: amount, ..empty })
            }
            What::PaidOut { yes, no, usdc, .. } => {
                // The contract writes down that it keeps a payment right before the payout it belongs to.
                let refused = mine
                    .iter()
                    .any(|h| matches!(h.what, What::Held { .. }) && (h.block, h.index + 1) == (e.block, e.index) && h.tx == e.tx);
                Some(LineView {
                    kind: "payout",
                    yes: yes.to_string(),
                    no: no.to_string(),
                    usdc: usdc.to_string(),
                    held: refused && last_sent.is_none_or(|sent| sent < (e.block, e.index)),
                    ..empty
                })
            }
            _ => None,
        }
    };
    let older = events.len().saturating_sub(MOST_LINES);
    HistoryView {
        yes: side_view(&sums.yes),
        no: side_view(&sums.no),
        merged: sums.merged.to_string(),
        paid_out: sums.paid_out.to_string(),
        lines: events[older..].iter().filter_map(line).collect(),
        older,
    }
}

fn market_of(e: &Event) -> Option<B256> {
    match &e.what {
        What::Matched(m) => Some(m.market),
        What::Merged { market, .. } | What::PaidOut { market, .. } => Some(*market),
        _ => None,
    }
}

impl<S: Store, C: Chain> Service<S, C> {
    pub async fn rules_view(&self, usdc: Address) -> Answer<RulesView> {
        Ok(RulesView {
            chain_id: self.settings().chain_id,
            exchange: self.settings().exchange,
            usdc,
            lot: LOT.to_string(),
            launch_fee_bps: LAUNCH_FEE_BPS,
            min_buy: MIN_BUY.to_string(),
            max_buys_a_day: MAX_BUYS_A_DAY.to_string(),
            max_open_orders: MAX_OPEN_ORDERS,
            order_limit: self.chain.limits().await?.order.to_string(),
            now: self.chain.now().await?,
        })
    }

    pub fn health_view(&self) -> HealthView {
        HealthView {
            chain_id: self.settings().chain_id,
            exchange: self.settings().exchange,
            operator: self.chain.operator(),
            history_age: self.history_age().map(|age| age.as_secs()),
            market_requests: self.settings().market_requests,
            trading_wallets: self.wallets().count(),
        }
    }

    /// Every wallet that ever had a match in this market, or none when there is no such market.
    pub async fn traders_of(&self, id: B256) -> Answer<Option<Vec<Address>>> {
        if self.store.market(id).await?.is_none() {
            return Ok(None);
        }
        Ok(Some(self.store.traders(id).await?))
    }

    /// Every market that has words. One without them is not shown, because nobody could read what it is about.
    pub async fn markets_view(&self) -> Answer<Vec<MarketView>> {
        let all = self.store.all_markets().await?;
        if all.is_empty() {
            return Ok(Vec::new());
        }
        let ids: Vec<B256> = all.iter().map(|(id, _)| *id).collect();
        let (now, states) = self.chain.markets(&ids).await?;
        let mut out = Vec::new();
        for ((id, market), there) in all.iter().zip(states) {
            out.extend(self.view_of(*id, market, there, now).await?);
        }
        Ok(out)
    }

    pub async fn market_view(&self, id: B256) -> Answer<Option<MarketView>> {
        match self.store.market(id).await? {
            Some(market) => {
                let (now, states) = self.chain.markets(&[id]).await?;
                let Some(there) = states.into_iter().next() else { return Ok(None) };
                self.view_of(id, &market, there, now).await
            }
            None => Ok(None),
        }
    }

    async fn view_of(&self, id: B256, market: &Market, there: MarketNow, now: u64) -> Answer<Option<MarketView>> {
        let Some(terms) = self.store.terms(id).await? else { return Ok(None) };
        // Only when the events add up to what the contract holds: a part would look like the whole.
        let known = self.history_known() || there.status == MarketStatus::New;
        let sums = market_sums(&self.store.market_events(id).await?).filter(|s| known && s.locked == there.locked);
        let (status, outcome) = status(there.status);
        let trading = !there.paused && matches!(there.status, MarketStatus::New | MarketStatus::Open) && now < market.tradingEnds;
        Ok(Some(MarketView {
            id,
            terms_text: terms.text(),
            terms_hash: market.termsHash,
            category: terms.category,
            question: terms.question,
            rule: terms.rule,
            if_unclear: terms.if_unclear,
            source_name: terms.source_name,
            source_url: terms.source_url,
            trading_ends: market.tradingEnds,
            close_time: market.closeTime,
            cancel_time: market.cancelTime,
            dispute_window: market.disputeWindow,
            bond: market.bond.to_string(),
            fee_bps: market.feeBps,
            status,
            outcome,
            paused: there.paused,
            trading,
            locked: there.locked.to_string(),
            book: if trading { book(&self.orders_that_can_match(id).await?, now) } else { book(&[], now) },
            last_match: sums.and_then(|s| s.last).map(|(yes_cents, at)| LastMatch { yes_cents, at }),
            volume: sums.map(|s| s.volume.to_string()),
            now,
        }))
    }

    /// A price nobody can trade at is not shown.
    async fn orders_that_can_match(&self, id: B256) -> Answer<Vec<Record>> {
        let mut open = self.store.open_orders(id).await?;
        open.retain(|r| self.wallets().may_trade(&r.order.wallet));
        Ok(open)
    }

    pub async fn order_view(&self, hash: B256) -> Answer<Option<OrderView>> {
        let Some(mut r) = self.store.order(hash).await? else { return Ok(None) };
        // The wallet may have cancelled it on Arc a moment ago.
        if r.closed.is_none() && self.read_back(&r).await? {
            r = self.store.order(hash).await?.unwrap_or(r);
        }
        let events = self.store.market_events(r.order.marketId).await?;
        Ok(Some(order_view(&r, self.store.pending().await?.as_ref(), &events)))
    }

    /// The open orders of a wallet in every market, newest first.
    pub async fn open_orders_view(&self, wallet: Address) -> Answer<Vec<OrderView>> {
        let mut mine = self.orders_of(wallet, u64::MAX).await?.0;
        mine.retain(|r| r.closed.is_none());
        self.order_views(mine).await
    }

    async fn order_views(&self, mut records: Vec<Record>) -> Answer<Vec<OrderView>> {
        records.sort_unstable_by_key(|r| std::cmp::Reverse(r.seq));
        records.truncate(MOST_ORDERS);
        let pending = self.store.pending().await?;
        let mut events: BTreeMap<B256, Vec<Event>> = BTreeMap::new();
        let mut out = Vec::new();
        for r in records {
            let id = r.order.marketId;
            if let std::collections::btree_map::Entry::Vacant(place) = events.entry(id) {
                place.insert(self.store.market_events(id).await?);
            }
            out.push(order_view(&r, pending.as_ref(), &events[&id]));
        }
        Ok(out)
    }

    /// The wallet's orders since `since`, and its epoch. The ones it cancelled all at once on Arc are closed first.
    async fn orders_of(&self, wallet: Address, since: u64) -> Answer<(Vec<Record>, u64)> {
        // The epoch comes with any order; the hash does not have to exist.
        let epoch = self.chain.order(B256::ZERO, wallet).await?.epoch;
        let mut all = self.store.wallet_orders(wallet, since).await?;
        for r in all.iter_mut().filter(|r| r.closed.is_none() && r.order.epoch < epoch) {
            self.store.update(r.hash, r.filled, Some(Closed::Cancelled)).await?;
            r.closed = Some(Closed::Cancelled);
        }
        Ok((all, epoch))
    }

    /// `markets` is the list of `markets_view`, so many wallets can share it.
    pub async fn portfolio_view(&self, wallet: Address, markets: &[MarketView]) -> Answer<PortfolioView> {
        let now = self.chain.now().await?;
        let mut open = self.orders_of(wallet, u64::MAX).await?.0;
        open.retain(|r| r.closed.is_none() && now < r.order.expiry);
        let needed: u128 = open.iter().map(most_it_takes).sum();
        let known = self.history_known();
        let mine = self.store.wallet_events(wallet).await?;
        let mut by_market: BTreeMap<B256, Vec<Event>> = BTreeMap::new();
        for e in &mine {
            if let Some(id) = market_of(e) {
                by_market.entry(id).or_default().push(e.clone());
            }
        }
        let (mut complete, mut out) = (known, Vec::new());
        for m in markets {
            let events = by_market.remove(&m.id).unwrap_or_default();
            // Its volume is known only when its events add up. Then a wallet without any never had tokens in it.
            let waits = open.iter().any(|r| r.order.marketId == m.id);
            if events.is_empty() && m.volume.is_some() && !waits {
                continue;
            }
            complete &= m.volume.is_some();
            let has = self.chain.tokens(m.id, wallet).await?;
            if events.is_empty() && has == Tokens::default() && !waits {
                continue;
            }
            let sums = wallet_sums(&events, wallet).filter(|s| known && (s.yes_now, s.no_now) == (has.yes, has.no));
            complete &= sums.is_some();
            let last = events.last().map(|e| (e.block, e.index));
            let history = sums.map(|s| history_view(&s, &events, &mine, wallet));
            out.push((last, HoldingView { market: m.clone(), yes: has.yes.to_string(), no: has.no.to_string(), history }));
        }
        out.sort_by_key(|(last, _)| std::cmp::Reverse(*last));
        Ok(PortfolioView {
            wallet,
            usdc: self.chain.funds(wallet).await?.usdc.to_string(),
            needed: needed.to_string(),
            held: self.chain.unpaid(wallet).await?.to_string(),
            complete: complete && by_market.is_empty(),
            orders: self.order_views(open).await?,
            markets: out.into_iter().map(|(_, holding)| holding).collect(),
            other_markets: by_market.into_keys().collect(),
            now,
        })
    }

    pub async fn wallet_view(&self, wallet: Address, market: B256) -> Answer<WalletView> {
        let now = self.chain.now().await?;
        let (all, epoch) = self.orders_of(wallet, 0).await?;
        let open: Vec<&Record> = all.iter().filter(|r| r.closed.is_none() && now < r.order.expiry).collect();
        let offered = |yes: bool| -> u128 {
            open.iter().filter(|r| !r.order.buy && r.order.marketId == market && r.order.yes == yes).map(|r| r.left()).sum()
        };
        let day_ago = day_before(now);
        let funds = self.chain.funds(wallet).await?;
        let tokens = self.chain.tokens(market, wallet).await?;
        Ok(WalletView {
            wallet,
            epoch: epoch.to_string(),
            usdc: funds.usdc.to_string(),
            approved: funds.approved.to_string(),
            needed: open.iter().map(|r| most_it_takes(r)).sum::<u128>().to_string(),
            bought_today: all.iter().filter(|r| r.placed_at >= day_ago).map(Record::bought).sum::<u128>().to_string(),
            open_orders: open.len(),
            yes: tokens.yes.to_string(),
            no: tokens.no.to_string(),
            yes_offered: offered(true).to_string(),
            no_offered: offered(false).to_string(),
            orders: self.order_views(all.iter().filter(|r| r.order.marketId == market).cloned().collect()).await?,
        })
    }
}
