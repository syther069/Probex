//! What the server remembers. The list of orders and one note about the transaction under way; everything else is on Arc.
//! `migrations/001_orders.sql` has the same as tables.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use alloy::primitives::{Address, B256, Bytes};
use probex_core::{Market, Order, Refusal, Terms};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Closed {
    Filled,
    Cancelled,
    /// Its end time passed, or trading in its market ended.
    Expired,
    /// It could not be filled any more, for example because the wallet no longer has the USDC.
    Refused(Refusal),
    /// It was in a match, and the contract passed it over.
    Skipped,
}

#[derive(Clone, Debug)]
pub struct Record {
    pub order: Order,
    pub signature: Bytes,
    pub hash: B256,
    /// Its place in the line. Given by the store.
    pub seq: u64,
    pub placed_at: u64,
    pub filled: u128,
    pub closed: Option<Closed>,
}

impl Record {
    /// USDC of a buy: what was filled and what still can be, at its own price. 0 for a sale.
    pub fn bought(&self) -> u128 {
        if self.order.buy { probex_core::cost(self.filled + self.left(), self.order.priceCents) } else { 0 }
    }

    pub fn left(&self) -> u128 {
        if self.closed.is_some() { 0 } else { self.order.amount.saturating_sub(self.filled) }
    }
}

/// What a transaction does.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Job {
    Match { market: B256, taker: B256, makers: Vec<B256> },
    PayOut { market: B256, wallets: Vec<Address> },
}

/// One signed transaction, complete with its number, so sending it again can never do it twice.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Signed {
    pub hash: B256,
    pub raw: Bytes,
    pub fee_per_gas: u128,
}

/// The transaction under way. All copies in `sent` have the same number (nonce), so only one of them can be mined.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pending {
    pub job: Job,
    /// The orders of a match, the newer one first, with what each had filled when the match was planned.
    pub before: Vec<(B256, u128)>,
    pub call: Bytes,
    pub nonce: u64,
    pub sent: Vec<Signed>,
    /// Arc's time when the last copy was made.
    pub since: u64,
    /// Whether it may have been sent. Stored as true only after a last look at its orders, and before the first sending.
    pub released: bool,
}

/// One waiting order that was filled, as Arc did it. A match with several waiting orders has one of these for each.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Trade {
    /// The number of the transaction. Together with `maker` it names the trade.
    pub nonce: u64,
    pub market: B256,
    pub maker: B256,
    pub taker: B256,
    pub amount: u128,
    /// The price of YES in cents.
    pub yes_cents: u8,
    pub maker_usdc: u128,
    pub taker_usdc: u128,
    /// Paid by the newer order.
    pub fee: u128,
    /// USDC that changed hands: 1 for each pair made or ended, the price for a sale of tokens.
    pub volume: u128,
    /// Arc's time, and the transaction. Unknown when Arc did not say which copy counted.
    pub at: u64,
    pub tx: Option<B256>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Inserted {
    Stored,
    /// The same order was stored before. Nothing changed.
    AlreadyThere,
    /// Another order of this wallet was stored since `version` was read. Nothing changed.
    WalletChanged,
}

/// The store did not answer. Nothing is known about the change that was asked for; every one can be repeated.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoreError(pub String);

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "the store did not answer: {}", self.0)
    }
}
impl std::error::Error for StoreError {}

type Answer<T> = Result<T, StoreError>;

/// Each method is one step that happens completely or not at all, also when several servers call it at once.
pub trait Store: Send + Sync {
    /// Adds a market. Adding it again changes nothing.
    fn add_market(&self, id: B256, market: Market) -> impl Future<Output = Answer<()>> + Send;
    fn market(&self, id: B256) -> impl Future<Output = Answer<Option<Market>>> + Send;
    /// The words of a market. The first ones stay.
    fn set_terms(&self, id: B256, terms: Terms) -> impl Future<Output = Answer<()>> + Send;
    fn terms(&self, id: B256) -> impl Future<Output = Answer<Option<Terms>>> + Send;
    /// Every market, also the finished ones.
    fn all_markets(&self) -> impl Future<Output = Answer<Vec<(B256, Market)>>> + Send;
    /// Markets that are not finished.
    fn markets(&self) -> impl Future<Output = Answer<Vec<(B256, Market)>>> + Send;
    /// Everybody is paid: the market is not looked at again.
    fn finish_market(&self, id: B256) -> impl Future<Output = Answer<()>> + Send;

    /// Goes up with every order this wallet stores.
    fn wallet_version(&self, wallet: Address) -> impl Future<Output = Answer<u64>> + Send;
    /// Stores an order at the end of the line, only if the wallet is still at `version`.
    fn insert(&self, record: Record, version: u64) -> impl Future<Output = Answer<Inserted>> + Send;
    fn order(&self, hash: B256) -> impl Future<Output = Answer<Option<Record>>> + Send;
    /// Oldest first.
    fn open_orders(&self, market: B256) -> impl Future<Output = Answer<Vec<Record>>> + Send;
    /// Open orders of a wallet, and those placed at or after `since`.
    fn wallet_orders(&self, wallet: Address, since: u64) -> impl Future<Output = Answer<Vec<Record>>> + Send;
    /// Wallets whose orders filled in this market.
    fn traders(&self, market: B256) -> impl Future<Output = Answer<Vec<Address>>> + Send;
    /// Writes down what Arc says. `filled` never goes down, and a closed order stays closed for its first reason.
    fn update(&self, hash: B256, filled: u128, closed: Option<Closed>) -> impl Future<Output = Answer<()>> + Send;

    /// Writes down trades. One that is there already, by its number and its waiting order, stays as it is.
    fn add_trades(&self, trades: Vec<Trade>) -> impl Future<Output = Answer<()>> + Send;
    /// Oldest first.
    fn trades(&self, market: B256) -> impl Future<Output = Answer<Vec<Trade>>> + Send;

    /// Gives `who` the turn to send for a while. False while anybody has it.
    fn take_turn(&self, who: u64, time: Duration) -> impl Future<Output = Answer<bool>> + Send;
    fn end_turn(&self, who: u64) -> impl Future<Output = Answer<()>> + Send;
    fn pending(&self) -> impl Future<Output = Answer<Option<Pending>>> + Send;
    /// Replaces the note about the transaction under way. False, and nothing changes, when `who` does not have the turn.
    fn set_pending(&self, who: u64, pending: Option<Pending>) -> impl Future<Output = Answer<bool>> + Send;
}

/// Everything in memory, for tests. Copies share it, as several servers share one database.
#[derive(Clone, Default)]
pub struct MemoryStore(Arc<Mutex<Memory>>);

#[derive(Default)]
struct Memory {
    markets: Vec<(B256, Market, bool)>,
    orders: Vec<Record>,
    place: HashMap<B256, usize>,
    terms: HashMap<B256, Terms>,
    trades: Vec<Trade>,
    versions: HashMap<Address, u64>,
    turn: Option<(u64, Instant)>,
    pending: Option<Pending>,
}

impl MemoryStore {
    fn lock(&self) -> MutexGuard<'_, Memory> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Memory {
    fn has_turn(&self, who: u64) -> bool {
        self.turn.is_some_and(|(by, until)| by == who && Instant::now() < until)
    }
}

impl Store for MemoryStore {
    async fn add_market(&self, id: B256, market: Market) -> Answer<()> {
        let mut m = self.lock();
        if !m.markets.iter().any(|(i, ..)| *i == id) {
            m.markets.push((id, market, false));
        }
        Ok(())
    }

    async fn market(&self, id: B256) -> Answer<Option<Market>> {
        Ok(self.lock().markets.iter().find(|(i, ..)| *i == id).map(|(_, m, _)| m.clone()))
    }

    async fn set_terms(&self, id: B256, terms: Terms) -> Answer<()> {
        self.lock().terms.entry(id).or_insert(terms);
        Ok(())
    }

    async fn terms(&self, id: B256) -> Answer<Option<Terms>> {
        Ok(self.lock().terms.get(&id).cloned())
    }

    async fn all_markets(&self) -> Answer<Vec<(B256, Market)>> {
        Ok(self.lock().markets.iter().map(|(i, m, _)| (*i, m.clone())).collect())
    }

    async fn add_trades(&self, trades: Vec<Trade>) -> Answer<()> {
        let mut m = self.lock();
        for t in trades {
            if !m.trades.iter().any(|old| (old.nonce, old.maker) == (t.nonce, t.maker)) {
                m.trades.push(t);
            }
        }
        Ok(())
    }

    async fn trades(&self, market: B256) -> Answer<Vec<Trade>> {
        Ok(self.lock().trades.iter().filter(|t| t.market == market).cloned().collect())
    }

    async fn markets(&self) -> Answer<Vec<(B256, Market)>> {
        Ok(self.lock().markets.iter().filter(|(.., done)| !done).map(|(i, m, _)| (*i, m.clone())).collect())
    }

    async fn finish_market(&self, id: B256) -> Answer<()> {
        if let Some(m) = self.lock().markets.iter_mut().find(|(i, ..)| *i == id) {
            m.2 = true;
        }
        Ok(())
    }

    async fn wallet_version(&self, wallet: Address) -> Answer<u64> {
        Ok(self.lock().versions.get(&wallet).copied().unwrap_or(0))
    }

    async fn insert(&self, mut record: Record, version: u64) -> Answer<Inserted> {
        let mut m = self.lock();
        if m.place.contains_key(&record.hash) {
            return Ok(Inserted::AlreadyThere);
        }
        let now = m.versions.entry(record.order.wallet).or_insert(0);
        if *now != version {
            return Ok(Inserted::WalletChanged);
        }
        *now += 1;
        let at = m.orders.len();
        record.seq = at as u64;
        m.place.insert(record.hash, at);
        m.orders.push(record);
        Ok(Inserted::Stored)
    }

    async fn order(&self, hash: B256) -> Answer<Option<Record>> {
        let m = self.lock();
        Ok(m.place.get(&hash).map(|i| m.orders[*i].clone()))
    }

    async fn open_orders(&self, market: B256) -> Answer<Vec<Record>> {
        Ok(self.lock().orders.iter().filter(|r| r.closed.is_none() && r.order.marketId == market).cloned().collect())
    }

    async fn wallet_orders(&self, wallet: Address, since: u64) -> Answer<Vec<Record>> {
        let mine = |r: &&Record| r.order.wallet == wallet && (r.closed.is_none() || r.placed_at >= since);
        Ok(self.lock().orders.iter().filter(mine).cloned().collect())
    }

    async fn traders(&self, market: B256) -> Answer<Vec<Address>> {
        let mut out: Vec<Address> =
            self.lock().orders.iter().filter(|r| r.filled > 0 && r.order.marketId == market).map(|r| r.order.wallet).collect();
        out.sort_unstable();
        out.dedup();
        Ok(out)
    }

    async fn update(&self, hash: B256, filled: u128, closed: Option<Closed>) -> Answer<()> {
        let mut m = self.lock();
        if let Some(i) = m.place.get(&hash).copied() {
            let r = &mut m.orders[i];
            r.filled = r.filled.max(filled);
            r.closed = r.closed.or(closed);
        }
        Ok(())
    }

    async fn take_turn(&self, who: u64, time: Duration) -> Answer<bool> {
        let mut m = self.lock();
        let now = Instant::now();
        if m.turn.is_some_and(|(_, until)| now < until) {
            return Ok(false);
        }
        m.turn = Some((who, now + time));
        Ok(true)
    }

    async fn end_turn(&self, who: u64) -> Answer<()> {
        let mut m = self.lock();
        if m.turn.is_some_and(|(by, _)| by == who) {
            m.turn = None;
        }
        Ok(())
    }

    async fn pending(&self) -> Answer<Option<Pending>> {
        Ok(self.lock().pending.clone())
    }

    async fn set_pending(&self, who: u64, pending: Option<Pending>) -> Answer<bool> {
        let mut m = self.lock();
        if !m.has_turn(who) {
            return Ok(false);
        }
        m.pending = pending;
        Ok(true)
    }
}
