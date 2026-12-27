//! What the pages show, worked out from the order list and from Arc. Amounts are text, because whole numbers of this size do
//! not survive in every JSON reader.

use std::collections::BTreeMap;

use alloy::primitives::{Address, B256};
use probex_core::{LAUNCH_FEE_BPS, LOT, Market};
use serde::Serialize;

use crate::chain::{Chain, MarketStatus, Outcome};
use crate::service::{MAX_BUYS_A_DAY, MAX_OPEN_ORDERS, MIN_BUY, Service, WorkError, day_before, most_it_takes};
use crate::store::{Closed, Job, Pending, Record, Store, Trade};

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
    pub last_match: Option<LastMatch>,
    /// USDC that changed hands. Missing when this server did not see every match.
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
    pub tx: Option<B256>,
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

/// The newest orders of a wallet that one answer has.
const MOST_ORDERS: usize = 30;

fn status(s: MarketStatus) -> (&'static str, Option<&'static str>) {
    match s {
        MarketStatus::New => ("new", None),
        MarketStatus::Open => ("open", None),
        MarketStatus::Settling => ("settling", None),
        MarketStatus::Final(Outcome::Yes) => ("final", Some("yes")),
        MarketStatus::Final(Outcome::No) => ("final", Some("no")),
        MarketStatus::Final(Outcome::Cancelled) => ("final", Some("cancelled")),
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

fn order_view(r: &Record, pending: Option<&Pending>, trades: &[Trade]) -> OrderView {
    let on_its_way = pending
        .filter(|p| matches!(&p.job, Job::Match { taker, makers, .. } if *taker == r.hash || makers.contains(&r.hash)))
        .map(|p| if p.released { "sent" } else { "matched" });
    let (state, reason) = match (on_its_way, r.closed) {
        (Some(state), _) => (state, None),
        (None, None) => ("waiting", None),
        (None, Some(Closed::Filled)) => ("done", None),
        (None, Some(why)) => ("closed", Some(closed_code(why))),
    };
    let fills = trades.iter().filter(|t| t.maker == r.hash || t.taker == r.hash).map(|t| {
        let newer = t.taker == r.hash;
        FillView {
            amount: t.amount.to_string(),
            cents: if r.order.yes { t.yes_cents } else { 100 - t.yes_cents },
            usdc: (if newer { t.taker_usdc } else { t.maker_usdc }).to_string(),
            fee: (if newer { t.fee } else { 0 }).to_string(),
            at: t.at,
            tx: t.tx,
        }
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
        fills: fills.collect(),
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

    /// Every market that has words. One without them is not shown, because nobody could read what it is about.
    pub async fn markets_view(&self) -> Answer<Vec<MarketView>> {
        let mut out = Vec::new();
        for (id, market) in self.store.all_markets().await? {
            out.extend(self.view_of(id, &market).await?);
        }
        Ok(out)
    }

    pub async fn market_view(&self, id: B256) -> Answer<Option<MarketView>> {
        match self.store.market(id).await? {
            Some(market) => self.view_of(id, &market).await,
            None => Ok(None),
        }
    }

    async fn view_of(&self, id: B256, market: &Market) -> Answer<Option<MarketView>> {
        let Some(terms) = self.store.terms(id).await? else { return Ok(None) };
        let there = self.chain.market(id).await?;
        let now = self.chain.now().await?;
        let trades = self.store.trades(id).await?;
        let (status, outcome) = status(there.status);
        let trading = !there.paused && matches!(there.status, MarketStatus::New | MarketStatus::Open) && now < market.tradingEnds;
        // The contract knows this market, but this list has no match in it: it does not know what happened before.
        let complete = there.status == MarketStatus::New || !trades.is_empty();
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
            book: if trading { book(&self.store.open_orders(id).await?, now) } else { book(&[], now) },
            last_match: trades.last().map(|t| LastMatch { yes_cents: t.yes_cents, at: t.at }),
            volume: complete.then(|| trades.iter().map(|t| t.volume).sum::<u128>().to_string()),
            now,
        }))
    }

    pub async fn order_view(&self, hash: B256) -> Answer<Option<OrderView>> {
        let Some(r) = self.store.order(hash).await? else { return Ok(None) };
        let trades = self.store.trades(r.order.marketId).await?;
        Ok(Some(order_view(&r, self.store.pending().await?.as_ref(), &trades)))
    }

    /// The open orders of a wallet in every market, newest first.
    pub async fn open_orders_view(&self, wallet: Address) -> Answer<Vec<OrderView>> {
        let mut mine = self.store.wallet_orders(wallet, u64::MAX).await?;
        mine.retain(|r| r.closed.is_none());
        self.order_views(mine).await
    }

    async fn order_views(&self, mut records: Vec<Record>) -> Answer<Vec<OrderView>> {
        records.sort_unstable_by_key(|r| std::cmp::Reverse(r.seq));
        records.truncate(MOST_ORDERS);
        let pending = self.store.pending().await?;
        let mut trades: BTreeMap<B256, Vec<Trade>> = BTreeMap::new();
        let mut out = Vec::new();
        for r in records {
            let id = r.order.marketId;
            if let std::collections::btree_map::Entry::Vacant(place) = trades.entry(id) {
                place.insert(self.store.trades(id).await?);
            }
            out.push(order_view(&r, pending.as_ref(), &trades[&id]));
        }
        Ok(out)
    }

    pub async fn wallet_view(&self, wallet: Address, market: B256) -> Answer<WalletView> {
        let now = self.chain.now().await?;
        let all = self.store.wallet_orders(wallet, 0).await?;
        let open: Vec<&Record> = all.iter().filter(|r| r.closed.is_none() && now < r.order.expiry).collect();
        let offered = |yes: bool| -> u128 {
            open.iter().filter(|r| !r.order.buy && r.order.marketId == market && r.order.yes == yes).map(|r| r.left()).sum()
        };
        let day_ago = day_before(now);
        let funds = self.chain.funds(wallet).await?;
        let tokens = self.chain.tokens(market, wallet).await?;
        // The epoch comes with any order; the hash does not have to exist.
        let epoch = self.chain.order(B256::ZERO, wallet).await?.epoch;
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
