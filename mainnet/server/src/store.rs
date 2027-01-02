//! What the server remembers: the markets, the list of orders, the history and one note about the transaction under way. What
//! is true about money is always on Arc. `postgres.rs` keeps it in a database; the one here forgets everything at the end.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, UNIX_EPOCH};

use alloy::primitives::{Address, B256, Bytes};
use probex_core::{Market, Order, Refusal, Terms};
use serde::{Deserialize, Serialize};

use crate::history::{Event, What};
use crate::support::{MOST_AN_HOUR, Message, NewMessage, SAME_FOR};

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
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Job {
    Match { market: B256, taker: B256, makers: Vec<B256> },
    PayOut { market: B256, wallets: Vec<Address> },
}

/// One signed transaction, complete with its number, so sending it again can never do it twice.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Signed {
    pub hash: B256,
    pub raw: Bytes,
    pub fee_per_gas: u128,
}

/// The transaction under way. All copies in `sent` have the same number (nonce), so only one of them can be mined.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Inserted {
    Stored,
    /// The same order was stored before. Nothing changed.
    AlreadyThere,
    /// Another order of this wallet was stored since `version` was read. Nothing changed.
    WalletChanged,
    /// The market is not on the list, or not any more. Nothing changed.
    NoMarket,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Added {
    New,
    /// It was on the list before.
    AlreadyThere,
    /// It was taken off the list, and that is for good. Nothing changed.
    Hidden,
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
    /// The time since 1970, by a clock that goes on while this program stands still.
    fn now(&self) -> impl Future<Output = Answer<Duration>> + Send;

    /// Adds a market with its words. Adding it again changes nothing, except that a market without words gets them.
    fn add_market(&self, id: B256, market: Market, terms: Option<Terms>) -> impl Future<Output = Answer<Added>> + Send;
    /// Takes a market off the list for good and closes its open orders. A hidden market is for no other method there any more.
    /// False, and nothing changes, when `who` does not have the turn: without it a match could be on its way.
    fn hide_market(&self, who: u64, id: B256) -> impl Future<Output = Answer<bool>> + Send;
    fn market(&self, id: B256) -> impl Future<Output = Answer<Option<Market>>> + Send;
    fn terms(&self, id: B256) -> impl Future<Output = Answer<Option<Terms>>> + Send;
    /// Every market, also the finished ones.
    fn all_markets(&self) -> impl Future<Output = Answer<Vec<(B256, Market)>>> + Send;
    /// Markets that are not finished.
    fn markets(&self) -> impl Future<Output = Answer<Vec<(B256, Market)>>> + Send;
    /// Everybody is paid: the market is not looked at again.
    fn finish_market(&self, id: B256) -> impl Future<Output = Answer<()>> + Send;

    /// Goes up with every order this wallet stores.
    fn wallet_version(&self, wallet: Address) -> impl Future<Output = Answer<u64>> + Send;
    /// Stores an order at the end of the line, only if the wallet is still at `version`. An order that is stored later, by any
    /// server, never gets a place before one that could be read already.
    fn insert(&self, record: Record, version: u64) -> impl Future<Output = Answer<Inserted>> + Send;
    fn order(&self, hash: B256) -> impl Future<Output = Answer<Option<Record>>> + Send;
    /// Oldest first.
    fn open_orders(&self, market: B256) -> impl Future<Output = Answer<Vec<Record>>> + Send;
    /// Open orders of a wallet, and those placed at or after `since`.
    fn wallet_orders(&self, wallet: Address, since: u64) -> impl Future<Output = Answer<Vec<Record>>> + Send;
    /// The orders that were stored last, in every market, newest first. For the owner's console.
    fn newest_orders(&self, most: usize) -> impl Future<Output = Answer<Vec<Record>>> + Send;
    /// Wallets that traded in this market, by the events and by their orders here: the events can be a moment behind, and
    /// the orders are gone when the store was lost.
    fn traders(&self, market: B256) -> impl Future<Output = Answer<Vec<Address>>> + Send;
    /// Writes down what Arc says. `filled` never goes down, and a closed order stays closed for its first reason.
    fn update(&self, hash: B256, filled: u128, closed: Option<Closed>) -> impl Future<Output = Answer<()>> + Send;
    /// Closes an open order because this server found that it cannot be filled. False, and nothing changes, when `who` does not
    /// have the turn: a server that stood still would judge by what was true before.
    fn close_order(&self, who: u64, hash: B256, why: Closed) -> impl Future<Output = Answer<bool>> + Send;

    /// The first block whose events are not here. 0 when nothing was read.
    fn history_next(&self) -> impl Future<Output = Answer<u64>> + Send;
    /// Stores the events of these blocks, both ends included, and that they were read. One that is there already, by its block
    /// and its index, stays as it is. False, and nothing changes, when blocks before `from` were never read.
    fn add_events(&self, from: u64, to: u64, events: Vec<Event>) -> impl Future<Output = Answer<bool>> + Send;
    /// Everything that is kept, oldest first.
    fn events(&self) -> impl Future<Output = Answer<Vec<Event>>> + Send;
    /// Matches, merges and payouts of a market. Oldest first, as in the next one.
    fn market_events(&self, market: B256) -> impl Future<Output = Answer<Vec<Event>>> + Send;
    /// Everything that is about a wallet, in every market.
    fn wallet_events(&self, wallet: Address) -> impl Future<Output = Answer<Vec<Event>>> + Send;

    /// Gives `who` the turn to send for a while. False while anybody has it.
    fn take_turn(&self, who: u64, time: Duration) -> impl Future<Output = Answer<bool>> + Send;
    fn end_turn(&self, who: u64) -> impl Future<Output = Answer<()>> + Send;
    fn pending(&self) -> impl Future<Output = Answer<Option<Pending>>> + Send;
    /// Replaces the note about the transaction under way. False, and nothing changes, when `who` does not have the turn.
    fn set_pending(&self, who: u64, pending: Option<Pending>) -> impl Future<Output = Answer<bool>> + Send;

    /// Keeps what a visitor wrote to us. False, and nothing is kept, when too many came within an hour.
    fn add_message(&self, message: NewMessage) -> impl Future<Output = Answer<bool>> + Send;
    /// Newest first.
    fn messages(&self, most: usize) -> impl Future<Output = Answer<Vec<Message>>> + Send;
    /// Marks a message as done, or as open again. False when there is none.
    fn mark_message(&self, id: i64, done: bool) -> impl Future<Output = Answer<bool>> + Send;
}

/// Everything in memory, for tests and for trying things out. Copies share it, as several servers share one database. Not for a
/// host that pauses programs: it is gone when the program ends, and the turn goes by the clock of this computer.
#[derive(Clone, Default)]
pub struct MemoryStore(Arc<Mutex<Memory>>);

#[derive(Default)]
struct Memory {
    markets: Vec<(B256, Market, bool)>,
    hidden: HashSet<B256>,
    orders: Vec<Record>,
    place: HashMap<B256, usize>,
    terms: HashMap<B256, Terms>,
    /// By block and index. The number is the first block that was not read.
    events: BTreeMap<(u64, u64), Event>,
    next_block: Option<u64>,
    versions: HashMap<Address, u64>,
    turn: Option<(u64, Instant)>,
    pending: Option<Pending>,
    messages: Vec<Message>,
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
    async fn now(&self) -> Answer<Duration> {
        UNIX_EPOCH.elapsed().map_err(|_| StoreError("the clock of this computer is wrong".to_owned()))
    }

    async fn add_market(&self, id: B256, market: Market, terms: Option<Terms>) -> Answer<Added> {
        let mut m = self.lock();
        if m.hidden.contains(&id) {
            return Ok(Added::Hidden);
        }
        if let Some(terms) = terms {
            m.terms.entry(id).or_insert(terms);
        }
        if m.markets.iter().any(|(i, ..)| *i == id) {
            return Ok(Added::AlreadyThere);
        }
        m.markets.push((id, market, false));
        Ok(Added::New)
    }

    async fn hide_market(&self, who: u64, id: B256) -> Answer<bool> {
        let mut m = self.lock();
        if !m.has_turn(who) {
            return Ok(false);
        }
        if m.markets.iter().any(|(i, ..)| *i == id) {
            m.markets.retain(|(i, ..)| *i != id);
            m.terms.remove(&id);
            m.hidden.insert(id);
        }
        for r in m.orders.iter_mut().filter(|r| r.order.marketId == id && r.closed.is_none()) {
            r.closed = Some(Closed::Expired);
        }
        Ok(true)
    }

    async fn market(&self, id: B256) -> Answer<Option<Market>> {
        Ok(self.lock().markets.iter().find(|(i, ..)| *i == id).map(|(_, m, _)| m.clone()))
    }

    async fn terms(&self, id: B256) -> Answer<Option<Terms>> {
        Ok(self.lock().terms.get(&id).cloned())
    }

    async fn all_markets(&self) -> Answer<Vec<(B256, Market)>> {
        Ok(self.lock().markets.iter().map(|(i, m, _)| (*i, m.clone())).collect())
    }

    async fn history_next(&self) -> Answer<u64> {
        Ok(self.lock().next_block.unwrap_or(0))
    }

    async fn add_events(&self, from: u64, to: u64, events: Vec<Event>) -> Answer<bool> {
        let mut m = self.lock();
        if m.next_block.is_some_and(|next| from > next) {
            return Ok(false);
        }
        for e in events {
            m.events.entry((e.block, e.index)).or_insert(e);
        }
        m.next_block = m.next_block.max(Some(to + 1));
        Ok(true)
    }

    async fn events(&self) -> Answer<Vec<Event>> {
        Ok(self.lock().events.values().cloned().collect())
    }

    async fn market_events(&self, market: B256) -> Answer<Vec<Event>> {
        let about = |e: &&Event| match &e.what {
            What::Matched(m) => m.market == market,
            What::Merged { market: id, .. } | What::PaidOut { market: id, .. } => *id == market,
            _ => false,
        };
        Ok(self.lock().events.values().filter(about).cloned().collect())
    }

    async fn wallet_events(&self, wallet: Address) -> Answer<Vec<Event>> {
        let about = |e: &&Event| match &e.what {
            What::Matched(m) => m.maker == wallet || m.taker == wallet,
            What::Merged { wallet: w, .. }
            | What::PaidOut { wallet: w, .. }
            | What::Held { wallet: w, .. }
            | What::Sent { wallet: w, .. } => *w == wallet,
            _ => false,
        };
        Ok(self.lock().events.values().filter(about).cloned().collect())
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
        if m.versions.get(&record.order.wallet).copied().unwrap_or(0) != version {
            return Ok(Inserted::WalletChanged);
        }
        if !m.markets.iter().any(|(i, ..)| *i == record.order.marketId) {
            return Ok(Inserted::NoMarket);
        }
        *m.versions.entry(record.order.wallet).or_insert(0) += 1;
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

    async fn newest_orders(&self, most: usize) -> Answer<Vec<Record>> {
        Ok(self.lock().orders.iter().rev().take(most).cloned().collect())
    }

    async fn traders(&self, market: B256) -> Answer<Vec<Address>> {
        let m = self.lock();
        let mut out: Vec<Address> =
            m.orders.iter().filter(|r| r.filled > 0 && r.order.marketId == market).map(|r| r.order.wallet).collect();
        for e in m.events.values() {
            if let What::Matched(x) = &e.what
                && x.market == market
            {
                out.extend([x.maker, x.taker]);
            }
        }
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

    async fn close_order(&self, who: u64, hash: B256, why: Closed) -> Answer<bool> {
        let mut m = self.lock();
        if !m.has_turn(who) {
            return Ok(false);
        }
        if let Some(i) = m.place.get(&hash).copied() {
            let r = &mut m.orders[i];
            r.closed = r.closed.or(Some(why));
        }
        Ok(true)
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

    async fn add_message(&self, new: NewMessage) -> Answer<bool> {
        let at = self.now().await?.as_secs().cast_signed();
        let mut m = self.lock();
        let same = |x: &Message| {
            (&x.kind, &x.network, &x.message, &x.contact, &x.wallet, &x.link)
                == (&new.kind, &new.network, &new.message, &new.contact, &new.wallet, &new.link)
        };
        if m.messages.iter().any(|x| at - x.at < SAME_FOR && same(x)) {
            return Ok(true);
        }
        let lately = m.messages.iter().filter(|x| at - x.at < 3_600).count();
        if lately >= MOST_AN_HOUR as usize {
            return Ok(false);
        }
        let id = m.messages.len() as i64 + 1;
        let NewMessage { kind, network, message, contact, wallet, link } = new;
        m.messages.push(Message { id, at, kind, network, message, contact, wallet, link, done: false });
        Ok(true)
    }

    async fn messages(&self, most: usize) -> Answer<Vec<Message>> {
        Ok(self.lock().messages.iter().rev().take(most).cloned().collect())
    }

    async fn mark_message(&self, id: i64, done: bool) -> Answer<bool> {
        Ok(self.lock().messages.iter_mut().find(|m| m.id == id).map(|m| m.done = done).is_some())
    }
}
