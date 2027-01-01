//! Accepting orders, matching them, and sending the matches and payouts to Arc.
//!
//! Sending is the delicate part. One server at a time has the turn. It signs a transaction and stores it, with its number,
//! looks once more whether an order in it was cancelled, stores that it is released, and only then sends it. When no answer comes, the same bytes are sent again, or a copy with the same number and a higher fee.
//! Arc takes one transaction per number, so it can never happen twice. When the number is used up, every order in it is
//! read back from Arc, whatever the answer was.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

use alloy::primitives::{Address, B256, Bytes};
use alloy::sol_types::{SolCall, SolError};
use probex_core::{
    Eip712Domain, Exchange, LOT, Market, Order, Refusal, Waiting, cancel_digest, check_order, cost, domain, fee_of, market_id,
    match_order, order_digest, order_hash, signer_of,
};

use crate::chain::{Chain, ChainError, MarketStatus, Outcome, Trial};
use crate::clock::Clock;
use crate::config::Wallets;
use crate::history::Reading;
use crate::store::{Closed, Inserted, Job, Pending, Record, Store, StoreError};

/// Rules of the site. The contract does not know them.
/// 0.10 USDC (owner's decision, 1 January 2027). A match costs the operator about 0.01 USDC whatever its size.
pub const MIN_BUY: u128 = 100_000;
pub const MAX_BUYS_A_DAY: u128 = 500_000_000;
pub const MAX_OPEN_ORDERS: usize = 20;
/// Bytes. Smart wallets with several owners need a few hundred.
pub const MAX_SIGNATURE: usize = 8_192;
const DAY: u64 = 86_400;

/// How long a request waits for the time of the store. Without it, everything that is kept counts as old.
const TIME_WITHIN: Duration = Duration::from_secs(4);
/// Waiting orders and wallets in one transaction. Far below Arc's limit of 16.7 million gas.
pub(crate) const MAX_MAKERS: usize = 20;
const MAX_WALLETS: usize = 50;
/// How often one round plans again after closing an order that turned out to be no good.
const MAX_PLANS: usize = 100;

#[derive(Clone, Copy, Debug)]
pub struct Settings {
    pub chain_id: u64,
    pub exchange: Address,
    /// The block the exchange was made in. Its history starts there.
    pub first_block: u64,
    /// How long a reading of the history that reached the newest block is good for.
    pub good_for: Duration,
    /// The pause between two questions about events. Arc's public node takes 12 in a row and then refuses; with 0.7 seconds
    /// between them it took all of 63 (measured 30 December 2026).
    pub between_ranges: Duration,
    /// How long a server keeps the turn. Longer than one round takes, and shorter than `work_within`: a server that was
    /// killed or paused keeps it until it runs out, and one request must be able to outlast that.
    pub turn: Duration,
    /// How often, and with what pause, it looks for a result before it leaves that to the next round.
    pub looks: u32,
    pub pause: Duration,
    /// Seconds without a result after which a copy with a higher fee is sent.
    pub replace_after: u64,
    /// Whether the owner can add and hide markets with a signed request (`listing.rs`).
    pub market_requests: bool,
    /// How long `POST /v1/work` stays open at most.
    pub work_within: Duration,
    /// The host pauses this program while no request is open.
    pub paused_when_idle: bool,
}

impl Settings {
    pub fn new(chain_id: u64, exchange: Address, first_block: u64) -> Self {
        Self {
            chain_id,
            exchange,
            first_block,
            good_for: Duration::from_secs(10),
            between_ranges: Duration::from_millis(700),
            turn: Duration::from_secs(30),
            looks: 20,
            pause: Duration::from_millis(500),
            replace_after: 30,
            market_requests: false,
            work_within: Duration::from_secs(50),
            paused_when_idle: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Placed {
    /// On the list, under this hash.
    Accepted(B256),
    /// This very order was accepted before.
    AlreadyThere(B256),
}

/// Why an order is not accepted.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Reject {
    /// The wallet is not on the list of those that may trade.
    NotInvited,
    UnknownMarket,
    TradingEnded,
    Paused,
    /// The rules of the contract.
    Order(Refusal),
    /// A buy of less than 1 USDC.
    TooSmall,
    /// 500 USDC of buys in 24 hours.
    DayLimit,
    TooManyOpenOrders,
    /// Its open orders together need more USDC than the wallet has.
    NotEnoughUsdc,
    /// They need more than the wallet allows the exchange to take.
    NotEnoughApproval,
    NotEnoughTokens,
    /// Several orders of this wallet arrived at once. Try again.
    Busy,
    Store(StoreError),
    Arc(ChainError),
}

impl From<StoreError> for Reject {
    fn from(e: StoreError) -> Self {
        Self::Store(e)
    }
}
impl From<ChainError> for Reject {
    fn from(e: ChainError) -> Self {
        Self::Arc(e)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CancelAnswer {
    Cancelled,
    /// Off the list, but a match with it was already on its way to Arc and may still fill it.
    MatchUnderWay,
    AlreadyClosed(Closed),
    Unknown,
    BadSignature,
}

/// What one round did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Step {
    /// Another server has the turn.
    Busy,
    Nothing,
    /// Used up its number on Arc, and all its orders were read back.
    Done(Job),
    /// Not sent: one of its orders was cancelled at the last moment, or the server that stored it stopped before sending it.
    Dropped(Job),
    /// On its way. The next round goes on with it.
    Waiting(Job),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WorkError {
    Store(StoreError),
    Arc(ChainError),
    /// The exchange refused a match for a reason that is not about an order, for example because this server no longer has the
    /// operator role. Nothing was closed; somebody has to look at it.
    Refused(Bytes),
    /// USDC itself moves for nobody. Nothing was closed or sent.
    UsdcStopped,
    /// The turn went to another server in the middle of it. Nothing was closed or sent.
    TurnLost,
}
impl std::fmt::Display for WorkError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Store(e) => e.fmt(f),
            Self::Arc(e) => e.fmt(f),
            Self::Refused(why) => write!(f, "the exchange refuses matches: {why}"),
            Self::UsdcStopped => f.write_str("USDC is stopped by its issuer"),
            Self::TurnLost => f.write_str("another server has the turn now"),
        }
    }
}
impl std::error::Error for WorkError {}
impl From<StoreError> for WorkError {
    fn from(e: StoreError) -> Self {
        Self::Store(e)
    }
}
impl From<ChainError> for WorkError {
    fn from(e: ChainError) -> Self {
        Self::Arc(e)
    }
}

pub struct Service<S, C> {
    pub store: S,
    pub chain: C,
    settings: Settings,
    domain: Eip712Domain,
    wallets: Wallets,
    /// The first half of the name each round takes the turn with. The second half counts the rounds.
    me: u64,
    rounds: AtomicU32,
    /// This server is about to end: it sends no new match or payout.
    stopping: AtomicBool,
    pub(crate) clock: Clock,
    pub(crate) reading: Reading,
}

/// A match that is worked out but not sent.
struct Plan {
    taker: Record,
    makers: Vec<Record>,
    taker_usdc: u128,
    maker_usdc: Vec<u128>,
    amounts: Vec<u128>,
}

enum Checked {
    Good,
    /// Something was closed or had changed, so the plan has to be made again.
    Again,
}

enum Tried {
    Send(Bytes),
    Again,
    /// Nothing in this market can be sent now.
    Stop,
}

impl<S: Store, C: Chain> Service<S, C> {
    /// `me` must be another number for every server that runs, for example a random one.
    pub fn new(store: S, chain: C, settings: Settings, me: u32) -> Self {
        let domain = domain(settings.chain_id, settings.exchange);
        let (me, rounds, reading) = (u64::from(me) << 32, AtomicU32::new(0), Reading::default());
        Self {
            store,
            chain,
            settings,
            domain,
            wallets: Wallets::Everyone,
            me,
            rounds,
            stopping: AtomicBool::new(false),
            clock: Clock::default(),
            reading,
        }
    }

    /// Takes and matches only the orders of these wallets.
    pub fn only_for(self, wallets: Wallets) -> Self {
        Self { wallets, ..self }
    }

    /// Asks the store for the time. Every request does this first, because the program may have stood still before it. True when
    /// it did: then nothing that was kept is used any more, connections included.
    pub async fn look_at_clock(&self) -> bool {
        let Ok(Ok(time)) = tokio::time::timeout(TIME_WITHIN, self.store.now()).await else {
            self.clock.forget();
            return false;
        };
        let stood = self.clock.set(time);
        if stood {
            self.chain.after_pause();
        }
        stood
    }

    /// From now on only the transaction under way is worked on. It is finished, or its note stays for the next server.
    pub fn stop(&self) {
        self.stopping.store(true, Ordering::Relaxed);
    }

    pub fn stopping(&self) -> bool {
        self.stopping.load(Ordering::Relaxed)
    }

    pub fn wallets(&self) -> &Wallets {
        &self.wallets
    }

    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    pub(crate) fn domain(&self) -> &Eip712Domain {
        &self.domain
    }

    /// Another one for every time the turn is taken.
    pub(crate) fn next_name(&self) -> u64 {
        self.me | u64::from(self.rounds.fetch_add(1, Ordering::Relaxed))
    }

    pub async fn add_market(&self, market: Market) -> Result<B256, StoreError> {
        let id = market_id(&market);
        self.store.add_market(id, market, None).await?;
        Ok(id)
    }

    // ------------------------------------------------------------------------------------------------ orders

    /// Checks an order and puts it at the end of the line. Repeating it is harmless.
    pub async fn place(&self, order: Order, signature: Bytes) -> Result<Placed, Reject> {
        // Before anything is stored, or asked of Arc.
        if !self.wallets.may_trade(&order.wallet) {
            return Err(Reject::NotInvited);
        }
        let hash = order_hash(&order);
        if self.store.order(hash).await?.is_some() {
            return Ok(Placed::AlreadyThere(hash));
        }
        let market = self.store.market(order.marketId).await?.ok_or(Reject::UnknownMarket)?;
        let now = self.chain.now().await?;
        if now >= market.tradingEnds {
            return Err(Reject::TradingEnded);
        }
        let there = self.chain.market(order.marketId).await?;
        if there.paused {
            return Err(Reject::Paused);
        }
        if !matches!(there.status, MarketStatus::New | MarketStatus::Open) {
            return Err(Reject::TradingEnded);
        }
        let on_chain = self.chain.order(hash, order.wallet).await?;
        let limits = self.chain.limits().await?;
        check_order(&order, order.marketId, limits.order, now, on_chain.epoch).map_err(Reject::Order)?;
        if order.maxFeeBps < market.feeBps {
            return Err(Reject::Order(Refusal::FeeTooHigh));
        }
        // Not zero only when this order was on a list before that is lost.
        let filled = on_chain.filled.ok_or(Reject::Order(Refusal::Cancelled))?;
        if filled >= order.amount {
            return Err(Reject::Order(Refusal::Filled));
        }
        if order.buy && cost(order.amount, order.priceCents) < MIN_BUY {
            return Err(Reject::TooSmall);
        }
        if !self.signed(order.wallet, order_digest(&order, &self.domain), &signature).await? {
            return Err(Reject::Order(Refusal::BadSignature));
        }
        let record = Record { order, signature, hash, seq: 0, placed_at: now, filled, closed: None };
        for _ in 0..3 {
            // The version is read first: an order stored after this line makes the insert fail, and everything is looked at again.
            let version = self.store.wallet_version(record.order.wallet).await?;
            self.check_wallet(&record, now).await?;
            match self.store.insert(record.clone(), version).await? {
                Inserted::Stored => return Ok(Placed::Accepted(hash)),
                Inserted::AlreadyThere => return Ok(Placed::AlreadyThere(hash)),
                Inserted::NoMarket => return Err(Reject::UnknownMarket),
                Inserted::WalletChanged => {}
            }
        }
        Err(Reject::Busy)
    }

    /// Whether the wallet can keep all its open orders, this one included.
    async fn check_wallet(&self, new: &Record, now: u64) -> Result<(), Reject> {
        let o = &new.order;
        let day_ago = day_before(now);
        let mine = self.store.wallet_orders(o.wallet, day_ago).await?;
        let open = || mine.iter().filter(|r| r.closed.is_none() && now < r.order.expiry);
        if open().count() >= MAX_OPEN_ORDERS {
            return Err(Reject::TooManyOpenOrders);
        }
        if !o.buy {
            let same = open().filter(|r| !r.order.buy && r.order.marketId == o.marketId && r.order.yes == o.yes);
            let needed = same.map(Record::left).fold(new.left(), u128::saturating_add);
            let has = self.chain.tokens(o.marketId, o.wallet).await?;
            return if needed > if o.yes { has.yes } else { has.no } { Err(Reject::NotEnoughTokens) } else { Ok(()) };
        }
        let whole = cost(o.amount, o.priceCents);
        let today = mine.iter().filter(|r| r.placed_at >= day_ago);
        let bought = today.map(Record::bought).fold(whole, u128::saturating_add);
        if bought > MAX_BUYS_A_DAY {
            return Err(Reject::DayLimit);
        }
        let needed = open().filter(|r| r.order.buy).map(most_it_takes).fold(most_it_takes(new), u128::saturating_add);
        let funds = self.chain.funds(o.wallet).await?;
        if needed > funds.usdc {
            return Err(Reject::NotEnoughUsdc);
        }
        if needed > funds.approved {
            return Err(Reject::NotEnoughApproval);
        }
        Ok(())
    }

    /// Takes an order off the list, for the wallet that signed it. Only `cancelOrder` on Arc is certain, because this list is
    /// ours: the answer says when a match was already on its way.
    pub async fn cancel(&self, hash: B256, signature: &Bytes) -> Result<CancelAnswer, WorkError> {
        let Some(r) = self.store.order(hash).await? else { return Ok(CancelAnswer::Unknown) };
        if !self.signed(r.order.wallet, cancel_digest(hash, &self.domain), signature).await? {
            return Ok(CancelAnswer::BadSignature);
        }
        if let Some(why) = r.closed {
            return Ok(CancelAnswer::AlreadyClosed(why));
        }
        self.store.update(hash, r.filled, Some(Closed::Cancelled)).await?;
        // Read after closing it: a match that is stored later no longer has this order in it, or is caught by `still_open`.
        let under_way = match self.store.pending().await?.map(|p| p.job) {
            Some(Job::Match { taker, makers, .. }) => taker == hash || makers.contains(&hash),
            _ => false,
        };
        Ok(if under_way { CancelAnswer::MatchUnderWay } else { CancelAnswer::Cancelled })
    }

    pub(crate) async fn signed(&self, wallet: Address, digest: B256, signature: &Bytes) -> Result<bool, ChainError> {
        if signature.len() > MAX_SIGNATURE {
            return Ok(false);
        }
        Ok(signer_of(digest, signature) == Some(wallet) || self.chain.smart_wallet_signed(wallet, digest, signature).await?)
    }

    // ------------------------------------------------------------------------------------------------ sending

    /// Works until there is nothing left to do or a transaction does not get an answer. Call it after every order and after a
    /// result became final. It waits for its turn: the one that has it may have looked just before that order came.
    pub async fn work(&self) -> Result<Vec<Step>, WorkError> {
        let mut steps = Vec::new();
        let mut looks = 0;
        loop {
            let step = self.round().await?;
            if step == Step::Busy && looks < self.settings.looks && !self.stopping() {
                looks += 1;
                tokio::time::sleep(self.settings.pause).await;
                continue;
            }
            let go_on = matches!(step, Step::Done(_) | Step::Dropped(_));
            steps.push(step);
            if !go_on {
                return Ok(steps);
            }
        }
    }

    /// One round: goes on with the transaction under way, or sends the next match or payout.
    pub async fn round(&self) -> Result<Step, WorkError> {
        let me = self.next_name();
        if !self.store.take_turn(me, self.settings.turn).await? {
            return Ok(Step::Busy);
        }
        let result = self.my_turn(me).await;
        self.store.end_turn(me).await?;
        result
    }

    async fn my_turn(&self, me: u64) -> Result<Step, WorkError> {
        if let Some(pending) = self.store.pending().await? {
            return self.go_on(me, pending).await;
        }
        let mut trouble = None;
        let markets = self.store.markets().await?;
        if markets.is_empty() || self.stopping() {
            return Ok(Step::Nothing);
        }
        // When Arc does not answer at all, there is no point in asking about every market.
        let now = self.chain.now().await?;
        for (id, market) in markets {
            if self.stopping() {
                return Ok(Step::Nothing);
            }
            match self.next_job(me, id, &market, now).await {
                // Nothing of it is stored yet, so it is as if it was never planned.
                Ok(Some(_)) if self.stopping() => return Ok(Step::Nothing),
                Ok(Some(pending)) => return self.send(me, pending).await,
                Ok(None) => {}
                Err(WorkError::Store(e)) => return Err(e.into()),
                Err(WorkError::TurnLost) => return Ok(Step::Busy),
                // One market with a problem must not hold up the others.
                Err(e) => trouble = trouble.or(Some(e)),
            }
        }
        trouble.map_or(Ok(Step::Nothing), Err)
    }

    /// The next match or payout of a market, signed but not stored.
    async fn next_job(&self, me: u64, id: B256, market: &Market, now: u64) -> Result<Option<Pending>, WorkError> {
        // Nothing waits, so there is nothing to match and no reason to ask Arc about this market.
        if now < market.tradingEnds && self.store.open_orders(id).await?.is_empty() {
            return Ok(None);
        }
        let there = self.chain.market(id).await?;
        if now >= market.tradingEnds {
            for r in self.store.open_orders(id).await? {
                self.store.update(r.hash, r.filled, Some(Closed::Expired)).await?;
            }
            return self.next_payout(id, there.status, there.locked).await;
        }
        if there.paused || !matches!(there.status, MarketStatus::New | MarketStatus::Open) {
            return Ok(None);
        }
        for _ in 0..MAX_PLANS {
            let Some(mut plan) = self.plan(id, market).await? else { return Ok(None) };
            if matches!(self.check_plan(me, &plan, market).await?, Checked::Again) {
                continue;
            }
            match self.try_plan(me, &mut plan, market).await? {
                Tried::Send(call) => {
                    let makers = plan.makers.iter().map(|m| m.hash).collect();
                    let before = [&plan.taker].into_iter().chain(&plan.makers).map(|r| (r.hash, r.filled)).collect();
                    let job = Job::Match { market: id, taker: plan.taker.hash, makers };
                    return Ok(Some(self.sign(job, before, call).await?));
                }
                Tried::Again => {}
                Tried::Stop => return Ok(None),
            }
        }
        Ok(None)
    }

    /// Replays the open orders in the order they came. The first one that meets an older one is the newer order of the match.
    async fn plan(&self, id: B256, market: &Market) -> Result<Option<Plan>, WorkError> {
        let now = self.chain.now().await?;
        let limits = self.chain.limits().await?;
        let locked = self.chain.market(id).await?.locked;
        let room = limits.market.saturating_sub(locked).min(limits.total.saturating_sub(limits.total_locked));
        let mut records: Vec<Record> = Vec::new();
        let mut waiting: Vec<Waiting> = Vec::new();
        for r in self.store.open_orders(id).await? {
            if now >= r.order.expiry {
                self.store.update(r.hash, r.filled, Some(Closed::Expired)).await?;
                continue;
            }
            // Its wallet may have been taken off the list since. It waits and meets nobody.
            if !self.wallets.may_trade(&r.order.wallet) {
                continue;
            }
            let mut fills = match_order(&r.order, r.left(), &waiting, market.feeBps, room);
            if fills.is_empty() {
                waiting.push(Waiting { order: r.order.clone(), left: r.left(), seq: r.seq });
                records.push(r);
                continue;
            }
            fills.truncate(MAX_MAKERS);
            return Ok(Some(Plan {
                taker_usdc: fills.iter().map(|f| f.taker_usdc + f.fee).sum(),
                makers: fills.iter().map(|f| records[f.waiting].clone()).collect(),
                maker_usdc: fills.iter().map(|f| f.maker_usdc).collect(),
                amounts: fills.iter().map(|f| f.amount).collect(),
                taker: r,
            }));
        }
        Ok(None)
    }

    /// Asks Arc about every order of the plan again. One that cannot be filled any more is closed.
    async fn check_plan(&self, me: u64, plan: &Plan, market: &Market) -> Result<Checked, WorkError> {
        let mut again = false;
        for r in plan.makers.iter().chain([&plan.taker]) {
            again |= self.read_back(r).await?;
        }
        if again {
            return Ok(Checked::Again);
        }
        // What one wallet has to bring in this match, all its orders together.
        let mut usdc: HashMap<Address, u128> = HashMap::new();
        let mut tokens: HashMap<(Address, bool), u128> = HashMap::new();
        let makers = plan.makers.iter().zip(&plan.maker_usdc).zip(&plan.amounts).map(|((r, u), a)| (r, *u, *a));
        for (r, pays, amount) in makers.chain([(&plan.taker, plan.taker_usdc, plan.amounts.iter().sum())]) {
            let o = &r.order;
            let reason = if o.buy {
                let sum = usdc.entry(o.wallet).or_default();
                *sum += pays;
                (!self.pays(o.wallet, *sum).await?).then_some(Refusal::NoUsdc)
            } else {
                let sum = tokens.entry((o.wallet, o.yes)).or_default();
                *sum += amount;
                let has = self.chain.tokens(o.marketId, o.wallet).await?;
                (*sum > if o.yes { has.yes } else { has.no }).then_some(Refusal::NoTokens)
            };
            let reason = match reason {
                None if !self.signed(o.wallet, order_digest(o, &self.domain), &r.signature).await? => Some(Refusal::BadSignature),
                None if o.maxFeeBps < market.feeBps => Some(Refusal::FeeTooHigh),
                other => other,
            };
            if let Some(why) = reason {
                self.close(me, r.hash, Closed::Refused(why)).await?;
                return Ok(Checked::Again);
            }
        }
        // Also a match of two sales waits: the contract would have to keep back what it owes them.
        self.usdc_moves().await?;
        Ok(Checked::Good)
    }

    /// Closes an order that turned out to be no good, only while this server still has the turn. One that stood still since it
    /// asked Arc must not close an order that is good by now.
    async fn close(&self, me: u64, order: B256, why: Closed) -> Result<(), WorkError> {
        if self.store.close_order(me, order, why).await? { Ok(()) } else { Err(WorkError::TurnLost) }
    }

    /// Whether this wallet can pay. An error when nobody can, so that no order is blamed for it.
    async fn pays(&self, wallet: Address, usdc: u128) -> Result<bool, WorkError> {
        let can = self.chain.can_pay(wallet, usdc).await?;
        if !can {
            self.usdc_moves().await?;
        }
        Ok(can)
    }

    async fn usdc_moves(&self) -> Result<(), WorkError> {
        if self.chain.usdc_works().await? { Ok(()) } else { Err(WorkError::UsdcStopped) }
    }

    /// Tries the match on Arc without sending it. An order that makes it fail is closed, so a round always gets further. Any
    /// other failure closes nothing.
    async fn try_plan(&self, me: u64, plan: &mut Plan, market: &Market) -> Result<Tried, WorkError> {
        loop {
            let call = match_call(plan, market);
            let Trial::Reverts(why) = self.chain.try_call(&call).await? else { return Ok(Tried::Send(call)) };
            let selector: Option<[u8; 4]> = why.get(..4).and_then(|s| s.try_into().ok());
            let (record, reason) = match selector {
                Some(Exchange::NothingMatched::SELECTOR) if plan.makers.len() > 1 => {
                    // Every waiting order was passed over. The first one alone shows whether it is to blame.
                    plan.makers.truncate(1);
                    continue;
                }
                Some(Exchange::NothingMatched::SELECTOR) => (&plan.makers[0], Closed::Skipped),
                Some(Exchange::OrderRefused::SELECTOR) => {
                    let reason = why.last().and_then(|n| Refusal::from_contract(*n));
                    (&plan.taker, reason.map_or(Closed::Skipped, Closed::Refused))
                }
                Some(
                    Exchange::Paused::SELECTOR
                    | Exchange::TooLate::SELECTOR
                    | Exchange::WrongStatus::SELECTOR
                    | Exchange::OutOfGas::SELECTOR,
                ) => return Ok(Tried::Stop),
                // USDC has errors of its own. They are about the newer order only when it buys and can no longer pay, which it
                // could a moment ago (`check_plan`). A waiting order that cannot pay is passed over without an error.
                _ if plan.taker.order.buy && !self.pays(plan.taker.order.wallet, plan.taker_usdc).await? => {
                    (&plan.taker, Closed::Refused(Refusal::NoUsdc))
                }
                _ => return Err(WorkError::Refused(why)),
            };
            // USDC may have stopped just now. Then nobody can pay, and it is not this order's fault.
            self.usdc_moves().await?;
            self.close(me, record.hash, reason).await?;
            return Ok(Tried::Again);
        }
    }

    /// The next wallets a final market owes money. After a restart they are known once the history is read.
    async fn next_payout(&self, id: B256, status: MarketStatus, locked: u128) -> Result<Option<Pending>, WorkError> {
        let MarketStatus::Final(outcome) = status else { return Ok(None) };
        if locked == 0 {
            self.store.finish_market(id).await?;
            return Ok(None);
        }
        let mut wallets = Vec::new();
        for wallet in self.store.traders(id).await? {
            let has = self.chain.tokens(id, wallet).await?;
            let due = match outcome {
                Outcome::Yes => has.yes,
                Outcome::No => has.no,
                Outcome::Cancelled => has.yes.max(has.no),
            };
            if due > 0 {
                wallets.push(wallet);
            }
            if wallets.len() == MAX_WALLETS {
                break;
            }
        }
        if wallets.is_empty() {
            return Ok(None);
        }
        self.usdc_moves().await?;
        let call = Exchange::payOutCall { marketId: id, wallets: wallets.clone() }.abi_encode().into();
        Ok(Some(self.sign(Job::PayOut { market: id, wallets }, Vec::new(), call).await?))
    }

    async fn sign(&self, job: Job, before: Vec<(B256, u128)>, call: Bytes) -> Result<Pending, WorkError> {
        let nonce = self.chain.next_nonce().await?;
        let sent = vec![self.chain.sign(&call, nonce, None).await?];
        Ok(Pending { job, before, call, nonce, sent, since: self.chain.now().await?, released: false })
    }

    async fn send(&self, me: u64, mut pending: Pending) -> Result<Step, WorkError> {
        // Stored before it is sent. Without the turn nothing is stored, and then nothing is sent.
        if !self.store.set_pending(me, Some(pending.clone())).await? {
            return Ok(Step::Busy);
        }
        if !self.still_open(&pending).await? {
            // Cancelled between planning and storing, and the user was told that no match is on its way.
            return self.drop_it(me, pending).await;
        }
        pending.released = true;
        if !self.store.set_pending(me, Some(pending.clone())).await? {
            return Ok(Step::Busy);
        }
        self.wait_for(me, pending).await
    }

    async fn drop_it(&self, me: u64, pending: Pending) -> Result<Step, WorkError> {
        Ok(if self.store.set_pending(me, None).await? { Step::Dropped(pending.job) } else { Step::Busy })
    }

    async fn still_open(&self, pending: &Pending) -> Result<bool, StoreError> {
        for (hash, _) in &pending.before {
            if self.store.order(*hash).await?.is_none_or(|r| r.closed.is_some()) {
                return Ok(false);
            }
        }
        Ok(true)
    }

    async fn go_on(&self, me: u64, mut pending: Pending) -> Result<Step, WorkError> {
        if !pending.released {
            // The server that stored it stopped before sending it. An order in it may be cancelled since, so it is planned again.
            return self.drop_it(me, pending).await;
        }
        if self.chain.next_nonce().await? > pending.nonce {
            return self.finish(me, pending).await;
        }
        let now = self.chain.now().await?;
        if let Some(fee) =
            pending.sent.last().map(|s| s.fee_per_gas).filter(|_| now >= pending.since + self.settings.replace_after)
        {
            let copy = self.chain.sign(&pending.call, pending.nonce, Some(fee)).await?;
            // Once the highest fee is reached, Arc would refuse a copy that does not pay more. The old one goes out again.
            if copy.fee_per_gas > fee {
                pending.sent.push(copy);
                pending.since = now;
                if !self.store.set_pending(me, Some(pending.clone())).await? {
                    return Ok(Step::Busy);
                }
            }
        }
        self.wait_for(me, pending).await
    }

    /// Sends the newest copy and looks for the result.
    async fn wait_for(&self, me: u64, pending: Pending) -> Result<Step, WorkError> {
        if let Some(newest) = pending.sent.last() {
            // An error here says nothing: the transaction may have arrived. Only its number tells.
            let _unclear = self.chain.send(&newest.raw).await;
        }
        for look in 0..self.settings.looks {
            if look > 0 {
                tokio::time::sleep(self.settings.pause).await;
            }
            if self.chain.next_nonce().await.is_ok_and(|n| n > pending.nonce) {
                return self.finish(me, pending).await;
            }
        }
        Ok(Step::Waiting(pending.job))
    }

    /// The number is used up, so nothing can happen to this transaction any more. Arc says what came of it. Everything is
    /// judged against what the orders had filled when the match was planned, so stopping halfway and repeating it is harmless.
    async fn finish(&self, me: u64, pending: Pending) -> Result<Step, WorkError> {
        let (mut traded, mut explained, mut passed_over) = (false, false, Vec::new());
        for (hash, before) in &pending.before {
            let Some(r) = self.store.order(*hash).await? else { continue };
            self.read_back(&r).await?;
            let Some(r) = self.store.order(*hash).await? else { continue };
            // Only this function closes an order of this match as skipped, so that is no news.
            explained |= r.closed.is_some_and(|why| why != Closed::Skipped);
            if r.filled > *before {
                traded = true;
            } else {
                passed_over.push(r);
            }
        }
        if !traded {
            // Nothing matched. Unless an order was closed meanwhile, or a trial fails now too, only a smart wallet can have
            // answered in another way when it counted. In those two cases the next round finds out what is wrong.
            passed_over.retain(|r| signer_of(order_digest(&r.order, &self.domain), &r.signature) != Some(r.order.wallet));
            if explained || passed_over.is_empty() || self.chain.try_call(&pending.call).await? != Trial::Works {
                passed_over.clear();
            }
        }
        // These would be passed over again, at our cost. A server that lost its turn may have read what a later match did, so
        // each is closed only with the turn.
        for r in passed_over {
            if !self.store.close_order(me, r.hash, Closed::Skipped).await? {
                return Ok(Step::Busy);
            }
        }
        if !self.store.set_pending(me, None).await? {
            return Ok(Step::Busy);
        }
        Ok(Step::Done(pending.job))
    }

    /// Writes down what Arc says about an order. True when that is news.
    pub(crate) async fn read_back(&self, r: &Record) -> Result<bool, WorkError> {
        let there = self.chain.order(r.hash, r.order.wallet).await?;
        let filled = there.filled.unwrap_or(r.filled);
        // The epoch only goes up. A lower one than the order's is the answer of a node that is behind.
        let closed = if there.filled.is_none() || there.epoch > r.order.epoch {
            Some(Closed::Cancelled)
        } else if filled >= r.order.amount {
            Some(Closed::Filled)
        } else {
            None
        };
        let news = filled > r.filled || (closed.is_some() && r.closed.is_none());
        if news {
            self.store.update(r.hash, filled, closed).await?;
        }
        Ok(news)
    }
}

/// The first second of the last 24 hours.
pub(crate) fn day_before(now: u64) -> u64 {
    now.saturating_sub(DAY) + 1
}

/// The USDC to have ready for the rest of an order: its price, the highest fee its wallet signed, and one unit of rounding
/// for each waiting order it can meet in one match.
pub(crate) fn most_it_takes(r: &Record) -> u128 {
    if !r.order.buy {
        return 0;
    }
    let rest = cost(r.left(), r.order.priceCents);
    rest.saturating_add(fee_of(rest, r.order.maxFeeBps)).saturating_add((r.left() / LOT).min(MAX_MAKERS as u128))
}

fn match_call(plan: &Plan, market: &Market) -> Bytes {
    Exchange::matchOrdersCall {
        terms: market.clone(),
        taker: plan.taker.order.clone(),
        takerSignature: plan.taker.signature.clone(),
        makers: plan.makers.iter().map(|m| m.order.clone()).collect(),
        makerSignatures: plan.makers.iter().map(|m| m.signature.clone()).collect(),
    }
    .abi_encode()
    .into()
}
