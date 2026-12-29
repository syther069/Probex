//! A chain in memory with the rules of the contract, which can lose transactions, keep them back and answer with errors.
#![allow(dead_code)]

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use alloy::primitives::{Address, B256, Bytes, U256, keccak256};
use alloy::signers::SignerSync;
use alloy::signers::local::PrivateKeySigner;
use alloy::sol_types::{SolCall, SolError};
use probex_core::{
    Eip712Domain, Exchange, LAUNCH_FEE_BPS, LOT, Market, Order, Refusal, Terms, cancel_digest, check_order, cost, crosses,
    domain, fee_of, market_id, order_digest, order_hash, signer_of,
};
use probex_server::chain::{Funds, LimitsNow, MarketNow, MarketStatus, MoneyNow, OnChain, Outcome, Tokens, Trial};
use probex_server::history::{Event, Match, What};
use probex_server::store::{Inserted, Pending, Record, Signed, StoreError};
use probex_server::{Chain, ChainError, Closed, MemoryStore, Service, Settings, Store};

pub const START: u64 = 1_800_000_000;
pub const CHAIN: u64 = 31_337;
pub const TOKEN: u128 = 1_000_000;
pub const EXCHANGE: Address = Address::repeat_byte(0xE5);
/// The block the exchange was made in.
pub const FIRST: u64 = 100;

/// What happens to the next transactions that are sent.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Post {
    #[default]
    Mined,
    /// It never arrives, and the sender gets an error.
    Lost,
    /// It arrives and waits, and the sender gets an error.
    Silent,
}

/// How a smart wallet answers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Smart {
    Honest(Address),
    /// Says yes when it is asked, and no inside a match.
    LiesInTheMatch,
    /// Says yes also when the match is tried, and no when it is mined.
    LiesWhenMined,
}

#[derive(Clone, Default)]
pub struct World {
    pub now: u64,
    pub usdc: HashMap<Address, u128>,
    pub approved: HashMap<Address, u128>,
    pub blocked: HashSet<Address>,
    /// The issuer of USDC stopped it: nobody can send any.
    pub usdc_stopped: bool,
    /// It stops in the moment a match is tried.
    pub stops_at_trial: bool,
    pub smart: HashMap<Address, Smart>,
    pub tokens: HashMap<(B256, Address), Tokens>,
    pub filled: HashMap<B256, Option<u128>>,
    pub epoch: HashMap<Address, u64>,
    pub status: HashMap<B256, MarketStatus>,
    pub locked: HashMap<B256, u128>,
    pub limit_market: u128,
    pub limit_total: u128,
    pub paused: bool,
    pub fees: u128,
    pub nonce: u64,
    pub post: Post,
    pub mempool: Vec<(u64, u128, Bytes)>,
    /// Every transaction that was mined, and whether it worked.
    pub mined: Vec<(Bytes, bool)>,
    /// The newest block. Every mined transaction makes one.
    pub height: u64,
    /// The transaction that runs now.
    pub tx: B256,
    /// What the contract wrote down, in order.
    pub logs: Vec<Event>,
    /// The node gives the events of this many blocks at once, at most; 0 means no limit.
    pub most_range: u64,
    /// The node answers this many more questions about events, then every one fails.
    pub log_reads: Option<u32>,
    /// The node takes a question about events and never answers.
    pub logs_hang: bool,
    /// The node that is asked for events is this many blocks behind, and does not say so.
    pub logs_behind: u64,
    /// The ranges that were asked for.
    pub ranges: Vec<(u64, u64)>,
    /// USDC of disputes that are not decided.
    pub bonds: u128,
    /// USDC that is missing in the contract. It can never happen; a page has to show it if it does.
    pub missing: u128,
    /// The contract's money cannot be read.
    pub money_offline: bool,
    /// How often it was asked for.
    pub money_reads: u32,
    /// USDC the contract keeps because USDC refused the payment.
    pub unpaid: HashMap<Address, u128>,
    pub sends: u32,
    pub offline: bool,
    /// The highest fee the chain adapter signs; 0 means no limit.
    pub most_fee: u128,
    /// Arc answers this many more questions about orders, then one fails.
    pub order_reads: Option<u32>,
    /// The operator role is with another wallet.
    pub role_gone: bool,
    /// What the next trials answer, whatever is true.
    pub refusals: Vec<Bytes>,
    /// Questions about this market fail.
    pub unreadable: Option<B256>,
    /// Gas for a call to this market cannot be estimated.
    pub no_estimate: Option<B256>,
}

pub const OPERATOR: Address = Address::repeat_byte(0x0b);

/// `AccessControlUnauthorizedAccount`, as OpenZeppelin sends it.
pub fn no_role() -> Bytes {
    let mut out = vec![0xe2, 0x51, 0x7d, 0x3f];
    out.extend([0; 64]);
    out.into()
}

type Refused = Bytes;

impl World {
    pub fn total_locked(&self) -> u128 {
        self.locked.values().sum()
    }

    /// USDC of everybody, in wallets, locked, or taken as a fee. Never changes.
    pub fn all_usdc(&self) -> u128 {
        self.usdc.values().sum::<u128>() + self.total_locked() + self.fees + self.unpaid.values().sum::<u128>()
    }

    pub fn write_down(&mut self, what: What) {
        let index = self.logs.iter().filter(|e| e.block == self.height).count() as u64;
        self.logs.push(Event { block: self.height, index, at: self.now, tx: self.tx, what });
    }

    /// A transaction of a user, in a block of its own.
    fn block(&mut self) {
        self.height += 1;
        self.tx = keccak256(self.height.to_be_bytes());
    }

    fn pay(&mut self, wallet: Address, usdc: u128) {
        if self.blocked.contains(&wallet) {
            *self.unpaid.entry(wallet).or_default() += usdc;
            self.write_down(What::Held { wallet, usdc });
        } else {
            *self.usdc.entry(wallet).or_default() += usdc;
        }
    }

    pub fn send_unpaid(&mut self, wallet: Address) {
        self.block();
        let usdc = self.unpaid.remove(&wallet).expect("something is kept");
        *self.usdc.entry(wallet).or_default() += usdc;
        self.write_down(What::Sent { wallet, usdc });
    }

    pub fn merge(&mut self, market: B256, wallet: Address, amount: u128) {
        self.block();
        let t = self.tokens.entry((market, wallet)).or_default();
        t.yes -= amount;
        t.no -= amount;
        *self.locked.entry(market).or_default() -= amount;
        *self.usdc.entry(wallet).or_default() += amount;
        self.write_down(What::Merged { market, wallet, amount });
    }

    pub fn propose(&mut self, market: B256, outcome: Outcome) {
        self.block();
        self.status.insert(market, MarketStatus::Settling);
        self.write_down(What::Proposed { market, outcome });
    }

    pub fn dispute(&mut self, market: B256, wallet: Address, bond: u128) {
        self.block();
        *self.usdc.get_mut(&wallet).expect("has USDC") -= bond;
        self.bonds += bond;
        self.write_down(What::Disputed { market });
    }

    /// `lost` is the bond of a dispute that changed nothing. It joins the fees.
    pub fn finalize(&mut self, market: B256, outcome: Outcome, lost: u128) {
        self.block();
        self.status.insert(market, MarketStatus::Final(outcome));
        self.write_down(What::Final { market, outcome });
        if lost > 0 {
            self.bonds -= lost;
            self.fees += lost;
            self.write_down(What::BondLost { usdc: lost });
        }
    }

    pub fn send_fees(&mut self) {
        self.block();
        let usdc = std::mem::take(&mut self.fees);
        self.write_down(What::FeesSent { usdc });
    }

    pub fn cancel_order(&mut self, order: &Order) {
        self.block();
        self.filled.insert(order_hash(order), None);
        self.write_down(What::Cancelled { order: order_hash(order) });
    }

    pub fn cancel_all(&mut self, wallet: Address) {
        self.block();
        let epoch = self.epoch.entry(wallet).or_default();
        *epoch += 1;
        self.write_down(What::AllCancelled { wallet });
    }

    fn take(&mut self, wallet: Address, amount: u128) -> bool {
        let has = self.usdc.get(&wallet).copied().unwrap_or(0);
        let may = self.approved.get(&wallet).copied().unwrap_or(0);
        if has < amount || may < amount || self.blocked.contains(&wallet) || self.usdc_stopped {
            return false;
        }
        self.usdc.insert(wallet, has - amount);
        self.approved.insert(wallet, may - amount);
        true
    }

    fn side(&mut self, o: &Order) -> &mut u128 {
        let t = self.tokens.entry((o.marketId, o.wallet)).or_default();
        if o.yes { &mut t.yes } else { &mut t.no }
    }

    fn check(&self, o: &Order, id: B256) -> Result<u128, Refusal> {
        check_order(o, id, 100_000_000, self.now, self.epoch.get(&o.wallet).copied().unwrap_or(0))?;
        match self.filled.get(&order_hash(o)).copied().unwrap_or(Some(0)) {
            None => Err(Refusal::Cancelled),
            Some(f) if f >= o.amount => Err(Refusal::Filled),
            Some(f) => Ok(o.amount - f),
        }
    }

    fn signed(&self, o: &Order, sig: &[u8], d: &Eip712Domain, mining: bool) -> bool {
        let digest = order_digest(o, d);
        signer_of(digest, sig) == Some(o.wallet)
            || match self.smart.get(&o.wallet) {
                Some(Smart::Honest(owner)) => signer_of(digest, sig) == Some(*owner),
                Some(Smart::LiesWhenMined) => !mining,
                Some(Smart::LiesInTheMatch) | None => false,
            }
    }

    /// `matchOrders`, as far as the server can tell the difference.
    fn match_orders(&mut self, c: &Exchange::matchOrdersCall, d: &Eip712Domain, mining: bool) -> Result<(), Refused> {
        let refuse = |r: Refusal| Bytes::from(Exchange::OrderRefused { reason: r as u8 }.abi_encode());
        let id = market_id(&c.terms);
        if self.role_gone {
            return Err(no_role());
        }
        if self.paused {
            return Err(Exchange::Paused {}.abi_encode().into());
        }
        if self.now >= c.terms.tradingEnds {
            return Err(Exchange::TooLate {}.abi_encode().into());
        }
        if !matches!(self.status.get(&id), None | Some(MarketStatus::New | MarketStatus::Open)) {
            return Err(Exchange::WrongStatus {}.abi_encode().into());
        }
        let taker = &c.taker;
        let wanted = self.check(taker, id).map_err(refuse)?;
        if taker.maxFeeBps < c.terms.feeBps {
            return Err(refuse(Refusal::FeeTooHigh));
        }
        if !self.signed(taker, &c.takerSignature, d, mining) {
            return Err(refuse(Refusal::BadSignature));
        }
        let (mut left, mut usdc, mut fees, mut due) = (wanted, 0u128, 0u128, Vec::new());
        for (maker, sig) in c.makers.iter().zip(&c.makerSignatures) {
            let Ok(open) = self.check(maker, id) else { continue };
            let mut amount = open.min(left);
            let pair = maker.yes != taker.yes;
            let room = self.limit_market.saturating_sub(self.locked.get(&id).copied().unwrap_or(0));
            let room = room.min(self.limit_total.saturating_sub(self.total_locked()));
            if pair && taker.buy {
                amount = amount.min(room - room % LOT);
            }
            if amount == 0 || !crosses(taker, maker) || !self.signed(maker, sig, d, mining) {
                continue;
            }
            let maker_usdc = cost(amount, maker.priceCents);
            if maker.buy {
                if !self.take(maker.wallet, maker_usdc) {
                    continue;
                }
                *self.side(maker) += amount;
            } else {
                if *self.side(maker) < amount {
                    continue;
                }
                *self.side(maker) -= amount;
                due.push((maker.wallet, maker_usdc));
            }
            let f = self.filled.entry(order_hash(maker)).or_insert(Some(0));
            *f = f.map(|x| x + amount);
            if pair {
                let l = self.locked.entry(id).or_default();
                *l = if taker.buy { *l + amount } else { l.checked_sub(amount).expect("every token is backed") };
            }
            let taker_usdc = if pair { amount - maker_usdc } else { maker_usdc };
            left -= amount;
            usdc += taker_usdc;
            let fee = fee_of(taker_usdc, c.terms.feeBps);
            fees += fee;
            self.write_down(What::Matched(Match {
                market: id,
                maker: maker.wallet,
                taker: taker.wallet,
                maker_order: order_hash(maker),
                taker_order: order_hash(taker),
                maker_buys: maker.buy,
                maker_yes: maker.yes,
                taker_buys: taker.buy,
                taker_yes: taker.yes,
                cents: maker.priceCents,
                amount,
                fee,
            }));
        }
        let amount = wanted - left;
        if amount == 0 {
            return Err(Exchange::NothingMatched {}.abi_encode().into());
        }
        if taker.buy {
            if !self.take(taker.wallet, usdc + fees) {
                return Err(Bytes::from_static(b"\x08\xc3\x79\xa0 USDC says no"));
            }
            *self.side(taker) += amount;
        } else {
            if *self.side(taker) < amount {
                return Err(refuse(Refusal::NoTokens));
            }
            *self.side(taker) -= amount;
            due.push((taker.wallet, usdc - fees));
        }
        for (wallet, sum) in due {
            self.pay(wallet, sum);
        }
        let f = self.filled.entry(order_hash(taker)).or_insert(Some(0));
        *f = f.map(|x| x + amount);
        self.fees += fees;
        self.status.insert(id, MarketStatus::Open);
        Ok(())
    }

    fn pay_out(&mut self, c: &Exchange::payOutCall) -> Result<(), Refused> {
        let Some(MarketStatus::Final(outcome)) = self.status.get(&c.marketId).copied() else {
            return Err(Exchange::WrongStatus {}.abi_encode().into());
        };
        for w in &c.wallets {
            let t = self.tokens.remove(&(c.marketId, *w)).unwrap_or_default();
            let due = match outcome {
                Outcome::Yes => t.yes,
                Outcome::No => t.no,
                Outcome::Cancelled => (t.yes + t.no) / 2,
            };
            if t == Tokens::default() {
                continue;
            }
            if due > 0 {
                self.pay(*w, due);
            }
            *self.locked.entry(c.marketId).or_default() -= due;
            self.write_down(What::PaidOut { market: c.marketId, wallet: *w, yes: t.yes, no: t.no, usdc: due });
        }
        Ok(())
    }

    fn run(&mut self, call: &Bytes, d: &Eip712Domain, mining: bool) -> Result<(), Refused> {
        let mut next = self.clone();
        if let Ok(c) = Exchange::matchOrdersCall::abi_decode(call) {
            next.match_orders(&c, d, mining)?;
        } else {
            next.pay_out(&Exchange::payOutCall::abi_decode(call).expect("a call the server makes"))?;
        }
        *self = next;
        Ok(())
    }

    /// Mines what waits: for each number the copy that pays most, and only that one.
    pub fn mine(&mut self, d: &Eip712Domain) {
        loop {
            let next = self.mempool.iter().filter(|t| t.0 == self.nonce).max_by_key(|t| t.1).cloned();
            let Some((_, fee, call)) = next else { return };
            let nonce = self.nonce;
            let raw = [&nonce.to_be_bytes()[..], &fee.to_be_bytes()[..], &call].concat();
            self.height += 1;
            self.tx = keccak256(raw);
            self.mempool.retain(|t| t.0 != nonce);
            self.nonce += 1;
            let ok = self.run(&call, d, true).is_ok();
            self.mined.push((call, ok));
        }
    }
}

#[derive(Clone)]
pub struct Fake {
    /// An order of the same wallet that another server stores while its USDC is looked at.
    pub stored_meanwhile: Arc<Mutex<Option<(MemoryStore, Record)>>>,
    /// An order that its wallet cancels in the moment a transaction is signed.
    pub cancelled_at_signing: Arc<Mutex<Option<(MemoryStore, B256)>>>,
    /// A wallet whose USDC leaves in the moment a match is tried.
    pub spent_at_trial: Arc<Mutex<Option<Address>>>,
    /// The order list. Whatever is sent must be written there first, as released.
    pub list: MemoryStore,
    pub world: Arc<Mutex<World>>,
    pub domain: Eip712Domain,
}

impl Fake {
    pub fn lock(&self) -> MutexGuard<'_, World> {
        self.world.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn mine(&self) {
        self.lock().mine(&self.domain);
    }

    fn read<T>(&self, f: impl FnOnce(&World) -> T) -> Result<T, ChainError> {
        let w = self.lock();
        if w.offline { Err(ChainError("offline".into())) } else { Ok(f(&w)) }
    }
}

impl Chain for Fake {
    fn operator(&self) -> Address {
        OPERATOR
    }
    async fn now(&self) -> Result<u64, ChainError> {
        self.read(|w| w.now)
    }
    async fn order(&self, hash: B256, wallet: Address) -> Result<OnChain, ChainError> {
        tokio::task::yield_now().await;
        {
            let mut w = self.lock();
            match w.order_reads {
                Some(0) => {
                    w.order_reads = None;
                    return Err(ChainError("timeout".into()));
                }
                Some(n) => w.order_reads = Some(n - 1),
                None => {}
            }
        }
        self.read(|w| OnChain {
            filled: w.filled.get(&hash).copied().unwrap_or(Some(0)),
            epoch: w.epoch.get(&wallet).copied().unwrap_or(0),
        })
    }
    async fn market(&self, id: B256) -> Result<MarketNow, ChainError> {
        if self.lock().unreadable == Some(id) {
            return Err(ChainError("timeout".into()));
        }
        self.read(|w| MarketNow {
            status: w.status.get(&id).copied().unwrap_or(MarketStatus::New),
            locked: w.locked.get(&id).copied().unwrap_or(0),
            paused: w.paused,
        })
    }
    async fn limits(&self) -> Result<LimitsNow, ChainError> {
        self.read(|w| LimitsNow {
            order: 100_000_000,
            market: w.limit_market,
            total: w.limit_total,
            total_locked: w.total_locked(),
        })
    }
    async fn tokens(&self, market: B256, wallet: Address) -> Result<Tokens, ChainError> {
        self.read(|w| w.tokens.get(&(market, wallet)).copied().unwrap_or_default())
    }
    async fn funds(&self, wallet: Address) -> Result<Funds, ChainError> {
        tokio::task::yield_now().await;
        let other = self.stored_meanwhile.lock().unwrap_or_else(PoisonError::into_inner).take();
        if let Some((store, record)) = other {
            let version = store.wallet_version(wallet).await.expect("answers");
            store.insert(record, version).await.expect("answers");
        }
        self.read(|w| Funds {
            usdc: w.usdc.get(&wallet).copied().unwrap_or(0),
            approved: w.approved.get(&wallet).copied().unwrap_or(0),
        })
    }
    async fn usdc_works(&self) -> Result<bool, ChainError> {
        self.read(|w| !w.usdc_stopped)
    }
    async fn can_pay(&self, wallet: Address, usdc: u128) -> Result<bool, ChainError> {
        self.read(|w| w.clone().take(wallet, usdc))
    }
    async fn smart_wallet_signed(&self, wallet: Address, digest: B256, signature: &Bytes) -> Result<bool, ChainError> {
        self.read(|w| match w.smart.get(&wallet) {
            Some(Smart::Honest(owner)) => signer_of(digest, signature) == Some(*owner),
            Some(_) => true,
            None => false,
        })
    }
    async fn try_call(&self, call: &Bytes) -> Result<Trial, ChainError> {
        {
            let spent = self.spent_at_trial.lock().unwrap_or_else(PoisonError::into_inner).take();
            let mut w = self.lock();
            if let Some(wallet) = spent {
                w.usdc.insert(wallet, 0);
            }
            w.usdc_stopped |= w.stops_at_trial;
            if !w.refusals.is_empty() {
                return Ok(Trial::Reverts(w.refusals.remove(0)));
            }
        }
        self.read(|w| match w.clone().run(call, &self.domain, false) {
            Ok(()) => Trial::Works,
            Err(why) => Trial::Reverts(why),
        })
    }
    async fn next_nonce(&self) -> Result<u64, ChainError> {
        self.read(|w| w.nonce)
    }
    async fn sign(&self, call: &Bytes, nonce: u64, above: Option<u128>) -> Result<Signed, ChainError> {
        let cancel = self.cancelled_at_signing.lock().unwrap_or_else(PoisonError::into_inner).take();
        if let Some((store, hash)) = cancel {
            store.update(hash, 0, Some(Closed::Cancelled)).await.expect("answers");
        }
        let bad = self.lock().no_estimate;
        if bad.is_some() && Exchange::matchOrdersCall::abi_decode(call).is_ok_and(|c| Some(market_id(&c.terms)) == bad) {
            return Err(ChainError("no estimate".into()));
        }
        let most = self.lock().most_fee;
        let fee = above.map_or(100, |a| a + a / 4 + 1).min(if most == 0 { u128::MAX } else { most });
        let mut raw = nonce.to_be_bytes().to_vec();
        raw.extend(fee.to_be_bytes());
        raw.extend(call.iter());
        self.read(|_| Signed { hash: keccak256(&raw), raw: raw.into(), fee_per_gas: fee })
    }
    async fn unpaid(&self, wallet: Address) -> Result<u128, ChainError> {
        self.read(|w| w.unpaid.get(&wallet).copied().unwrap_or(0))
    }
    async fn money(&self) -> Result<MoneyNow, ChainError> {
        self.lock().money_reads += 1;
        self.read(|w| {
            let parts =
                MoneyNow { held: 0, locked: w.total_locked(), bonds: w.bonds, kept: w.unpaid.values().sum(), fees: w.fees };
            // Counted here, so a wrong sum in `owed` shows.
            let held = parts.locked + parts.bonds + parts.kept + parts.fees - w.missing;
            (!w.money_offline).then_some(MoneyNow { held, ..parts })
        })?
        .ok_or_else(|| ChainError("no money".into()))
    }
    async fn head(&self) -> Result<u64, ChainError> {
        self.read(|w| w.height)
    }
    async fn events(&self, from: u64, to: u64) -> Result<Vec<Event>, ChainError> {
        tokio::task::yield_now().await;
        if self.lock().logs_hang {
            tokio::time::sleep(Duration::from_secs(600)).await;
        }
        {
            let mut w = self.lock();
            match w.log_reads {
                Some(0) => return Err(ChainError("no logs".into())),
                Some(n) => w.log_reads = Some(n - 1),
                None => {}
            }
            assert!(from <= to && to <= w.height, "{from} to {to}, but the newest is {}", w.height);
            if w.most_range > 0 && to - from >= w.most_range {
                return Err(ChainError("too many blocks".into()));
            }
            w.ranges.push((from, to));
        }
        self.read(|w| {
            let to = to.min(w.height.saturating_sub(w.logs_behind));
            w.logs.iter().filter(|e| (from..=to).contains(&e.block)).cloned().collect()
        })
    }
    async fn send(&self, raw: &Bytes) -> Result<(), ChainError> {
        tokio::task::yield_now().await;
        let note = self.list.pending().await.expect("answers");
        let mut w = self.lock();
        w.sends += 1;
        let nonce = u64::from_be_bytes(raw[..8].try_into().expect("8 bytes"));
        let written = note.is_some_and(|n| n.released && n.nonce == nonce && n.sent.iter().any(|s| s.raw == *raw));
        assert!(written || nonce < w.nonce, "sent before it was written down and released");
        let fee = u128::from_be_bytes(raw[8..24].try_into().expect("16 bytes"));
        let post = w.post;
        if post != Post::Lost && nonce >= w.nonce && !w.mempool.iter().any(|t| (t.0, t.1) == (nonce, fee)) {
            w.mempool.push((nonce, fee, raw.slice(24..)));
        }
        if post == Post::Mined {
            w.mine(&self.domain);
            Ok(())
        } else {
            Err(ChainError("no answer".into()))
        }
    }
}

/// Four wallets with 1,000 USDC, one market, and as many servers as a test wants.
pub struct Town {
    pub chain: Fake,
    pub store: MemoryStore,
    pub market: Market,
    pub id: B256,
    pub users: Vec<PrivateKeySigner>,
    salt: u64,
}

pub fn user(i: u8) -> PrivateKeySigner {
    PrivateKeySigner::from_bytes(&B256::with_last_byte(100 + i)).expect("a test key")
}

pub fn terms() -> Market {
    Market {
        termsHash: B256::repeat_byte(1),
        tradingEnds: START + 86_400,
        closeTime: START + 90_000,
        cancelTime: START + 90_000 + 5 * 86_400,
        disputeWindow: 86_400,
        bond: 50_000_000,
        feeBps: LAUNCH_FEE_BPS,
    }
}

impl Town {
    pub async fn new() -> Self {
        let users: Vec<_> = (0..4).map(user).collect();
        let mut world = World {
            now: START,
            limit_market: 1_000 * TOKEN,
            limit_total: 1_000 * TOKEN,
            nonce: 7,
            height: FIRST,
            ..Default::default()
        };
        for u in &users {
            world.usdc.insert(u.address(), 1_000 * TOKEN);
            world.approved.insert(u.address(), u128::MAX / 2);
        }
        let market = terms();
        let store = MemoryStore::default();
        let chain = Fake {
            stored_meanwhile: Arc::default(),
            cancelled_at_signing: Arc::default(),
            spent_at_trial: Arc::default(),
            list: store.clone(),
            world: Arc::new(Mutex::new(world)),
            domain: domain(CHAIN, EXCHANGE),
        };
        let town = Self { chain, store, id: market_id(&market), market, users, salt: 0 };
        town.server(0).add_market(town.market.clone()).await.expect("stored");
        town
    }

    pub fn server(&self, me: u32) -> Service<MemoryStore, Fake> {
        self.server_with(me, Duration::from_secs(60))
    }

    pub fn server_with(&self, me: u32, turn: Duration) -> Service<MemoryStore, Fake> {
        let mut s = Settings::new(CHAIN, EXCHANGE, FIRST);
        (s.looks, s.pause, s.turn) = (2, Duration::from_millis(1), turn);
        Service::new(self.store.clone(), self.chain.clone(), s, me)
    }

    /// Like a real one: it waits for its turn.
    pub fn server_that_waits(&self, me: u32) -> Service<MemoryStore, Fake> {
        let mut s = Settings::new(CHAIN, EXCHANGE, FIRST);
        (s.looks, s.pause) = (2_000, Duration::from_millis(1));
        Service::new(self.store.clone(), self.chain.clone(), s, me)
    }

    /// The program starts again: the order list is empty, Arc is as it was.
    pub async fn restart(&mut self) {
        self.store = MemoryStore::default();
        self.chain.list = self.store.clone();
        self.server(0).add_market(self.market.clone()).await.expect("stored");
    }

    pub fn order(&mut self, who: usize, buy: bool, yes: bool, cents: u8, hundredths: u128) -> Order {
        self.salt += 1;
        Order {
            wallet: self.users[who].address(),
            marketId: self.id,
            buy,
            yes,
            priceCents: cents,
            amount: hundredths * LOT,
            maxFeeBps: LAUNCH_FEE_BPS,
            expiry: START + 80_000,
            epoch: 0,
            salt: U256::from(self.salt),
        }
    }

    pub fn sign(&self, who: usize, o: &Order) -> Bytes {
        sign(&self.users[who], order_digest(o, &self.chain.domain))
    }

    pub fn sign_cancel(&self, who: usize, hash: B256) -> Bytes {
        sign(&self.users[who], cancel_digest(hash, &self.chain.domain))
    }

    pub fn tokens(&self, who: usize) -> (u128, u128) {
        let t = self.chain.lock().tokens.get(&(self.id, self.users[who].address())).copied().unwrap_or_default();
        (t.yes, t.no)
    }
}

pub fn sign(key: &PrivateKeySigner, digest: B256) -> Bytes {
    key.sign_hash_sync(&digest).expect("signs").as_bytes().to_vec().into()
}

/// The list as a slow server sees it: right after it stored a match that is not released, another server has the turn.
pub struct LosesTurn(pub MemoryStore);

type Answer<T> = Result<T, StoreError>;

impl Store for LosesTurn {
    async fn add_market(&self, id: B256, market: Market) -> Answer<()> {
        self.0.add_market(id, market).await
    }
    async fn market(&self, id: B256) -> Answer<Option<Market>> {
        self.0.market(id).await
    }
    async fn set_terms(&self, id: B256, terms: Terms) -> Answer<()> {
        self.0.set_terms(id, terms).await
    }
    async fn terms(&self, id: B256) -> Answer<Option<Terms>> {
        self.0.terms(id).await
    }
    async fn all_markets(&self) -> Answer<Vec<(B256, Market)>> {
        self.0.all_markets().await
    }
    async fn history_next(&self) -> Answer<u64> {
        self.0.history_next().await
    }
    async fn add_events(&self, from: u64, to: u64, events: Vec<Event>) -> Answer<bool> {
        self.0.add_events(from, to, events).await
    }
    async fn market_events(&self, market: B256) -> Answer<Vec<Event>> {
        self.0.market_events(market).await
    }
    async fn events(&self) -> Answer<Vec<Event>> {
        self.0.events().await
    }
    async fn wallet_events(&self, wallet: Address) -> Answer<Vec<Event>> {
        self.0.wallet_events(wallet).await
    }
    async fn markets(&self) -> Answer<Vec<(B256, Market)>> {
        self.0.markets().await
    }
    async fn finish_market(&self, id: B256) -> Answer<()> {
        self.0.finish_market(id).await
    }
    async fn wallet_version(&self, wallet: Address) -> Answer<u64> {
        self.0.wallet_version(wallet).await
    }
    async fn insert(&self, record: Record, version: u64) -> Answer<Inserted> {
        self.0.insert(record, version).await
    }
    async fn order(&self, hash: B256) -> Answer<Option<Record>> {
        self.0.order(hash).await
    }
    async fn open_orders(&self, market: B256) -> Answer<Vec<Record>> {
        self.0.open_orders(market).await
    }
    async fn wallet_orders(&self, wallet: Address, since: u64) -> Answer<Vec<Record>> {
        self.0.wallet_orders(wallet, since).await
    }
    async fn traders(&self, market: B256) -> Answer<Vec<Address>> {
        self.0.traders(market).await
    }
    async fn update(&self, hash: B256, filled: u128, closed: Option<Closed>) -> Answer<()> {
        self.0.update(hash, filled, closed).await
    }
    async fn take_turn(&self, who: u64, time: Duration) -> Answer<bool> {
        self.0.take_turn(who, time).await
    }
    async fn end_turn(&self, who: u64) -> Answer<()> {
        self.0.end_turn(who).await
    }
    async fn pending(&self) -> Answer<Option<Pending>> {
        self.0.pending().await
    }
    async fn set_pending(&self, who: u64, pending: Option<Pending>) -> Answer<bool> {
        let lost = pending.as_ref().is_some_and(|p| !p.released);
        let stored = self.0.set_pending(who, pending).await?;
        if lost {
            self.0.end_turn(who).await?;
            assert!(self.0.take_turn(9, Duration::from_secs(5)).await?);
        }
        Ok(stored)
    }
}
