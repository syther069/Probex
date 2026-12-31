//! What happened before: the events of the exchange, read from Arc once and kept. Trades, volume, payouts and what a wallet
//! paid come from here and from nowhere else, so a restart loses nothing.
//!
//! "Known" needs two things: the newest block was reached a moment ago, and the sums of the events are what the contract holds
//! now. A node that is behind answers with fewer events and no error, and the second check finds that.

use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use alloy::primitives::{Address, B256};
use probex_core::cost;
use tokio::sync::watch;

use crate::chain::{Chain, ChainError, EventsError, Outcome};
use crate::service::{Service, WorkError};
use crate::store::Store;

/// Blocks in one question. Arc's public nodes take 10,000; one that refuses gets smaller questions.
pub(crate) const MOST_BLOCKS: u64 = 10_000;
/// How often in a row the same question is asked again when the node says that they come too often. Then it gets a smaller one,
/// because some nodes say the same about too many blocks.
const TOO_OFTEN: u32 = 4;
/// Blocks that are read again each time, for a node that was behind and did not say so. An event still counts once.
const AGAIN: u64 = 100;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Event {
    /// With `index` the name of the event: Arc never takes a block back.
    pub block: u64,
    pub index: u64,
    /// Arc's time.
    pub at: u64,
    pub tx: B256,
    pub what: What,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum What {
    Matched(Match),
    Merged {
        market: B256,
        wallet: Address,
        amount: u128,
    },
    /// Tokens of a final market that were given up, and what they paid. `Held` comes right before it when USDC refused.
    PaidOut {
        market: B256,
        wallet: Address,
        yes: u128,
        no: u128,
        usdc: u128,
    },
    /// USDC refused a payment to this wallet, so the contract keeps it.
    Held {
        wallet: Address,
        usdc: u128,
    },
    /// Everything that was kept for the wallet was sent.
    Sent {
        wallet: Address,
        usdc: u128,
    },
    /// A result was proposed. Anyone can dispute it for a while.
    Proposed {
        market: B256,
        outcome: Outcome,
    },
    Disputed {
        market: B256,
    },
    /// The result is final. Without a proposal before it, nobody settled the market in time.
    Final {
        market: B256,
        outcome: Outcome,
    },
    /// The bond of a dispute that changed nothing. It joins the fees.
    BondLost {
        usdc: u128,
    },
    /// All fees and lost bonds went to the treasury.
    FeesSent {
        usdc: u128,
    },
    /// These two only make the list look at the orders again. They are not kept.
    Cancelled {
        order: B256,
    },
    AllCancelled {
        wallet: Address,
    },
}

/// One waiting order (the maker) that was filled by a newer one (the taker).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Match {
    pub market: B256,
    pub maker: Address,
    pub taker: Address,
    pub maker_order: B256,
    pub taker_order: B256,
    pub maker_buys: bool,
    pub maker_yes: bool,
    pub taker_buys: bool,
    pub taker_yes: bool,
    /// The price of the waiting order, for its own side.
    pub cents: u8,
    pub amount: u128,
    /// Paid by the taker.
    pub fee: u128,
}

impl Match {
    /// Two buys make pairs, two sales end them. Otherwise tokens change hands.
    fn pair(&self) -> bool {
        self.maker_yes != self.taker_yes
    }
    pub fn yes_cents(&self) -> u8 {
        if self.maker_yes { self.cents } else { 100 - self.cents }
    }
    pub fn maker_usdc(&self) -> u128 {
        cost(self.amount, self.cents)
    }
    /// Without the fee.
    pub fn taker_usdc(&self) -> u128 {
        if self.pair() { self.amount - self.maker_usdc() } else { self.maker_usdc() }
    }
    /// USDC that changed hands: 1 for each pair made or ended, the price for a sale of tokens.
    pub fn volume(&self) -> u128 {
        if self.pair() { self.amount } else { self.maker_usdc() }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MarketSums {
    pub volume: u128,
    /// What the contract must hold for this market after these events.
    pub locked: u128,
    /// The price of YES in the last match, and when.
    pub last: Option<(u8, u64)>,
}

/// `None` when the events cannot be all of them, because more was taken out than put in.
pub fn market_sums(events: &[Event]) -> Option<MarketSums> {
    let mut s = MarketSums::default();
    for e in events {
        match &e.what {
            What::Matched(m) => {
                s.volume += m.volume();
                s.last = Some((m.yes_cents(), e.at));
                if m.pair() {
                    s.locked = if m.taker_buys { s.locked + m.amount } else { s.locked.checked_sub(m.amount)? };
                }
            }
            What::Merged { amount, .. } => s.locked = s.locked.checked_sub(*amount)?,
            What::PaidOut { usdc, .. } => s.locked = s.locked.checked_sub(*usdc)?,
            _ => {}
        }
    }
    Some(s)
}

/// One wallet's trades in one side of a market. Amounts of USDC are without the fees.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SideSums {
    pub bought: u128,
    pub paid: u128,
    pub sold: u128,
    pub got: u128,
    /// For its buys and its sales. Only a newer order pays any.
    pub fees: u128,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct WalletSums {
    pub yes: SideSums,
    pub no: SideSums,
    pub merged: u128,
    pub paid_out: u128,
    /// The tokens the wallet must have after these events.
    pub yes_now: u128,
    pub no_now: u128,
}

/// What a wallet did in one market. `None` when the events cannot be all of them.
pub fn wallet_sums(events: &[Event], wallet: Address) -> Option<WalletSums> {
    let mut s = WalletSums::default();
    for e in events {
        match &e.what {
            What::Matched(m) => {
                if let Some(t) = trade_of(m, wallet) {
                    let (side, now) = if t.yes { (&mut s.yes, &mut s.yes_now) } else { (&mut s.no, &mut s.no_now) };
                    side.fees += t.fee;
                    if t.buys {
                        side.bought += m.amount;
                        side.paid += t.usdc;
                        *now += m.amount;
                    } else {
                        side.sold += m.amount;
                        side.got += t.usdc;
                        *now = now.checked_sub(m.amount)?;
                    }
                }
            }
            What::Merged { amount, .. } => {
                s.merged += amount;
                s.yes_now = s.yes_now.checked_sub(*amount)?;
                s.no_now = s.no_now.checked_sub(*amount)?;
            }
            What::PaidOut { yes, no, usdc, .. } => {
                s.paid_out += usdc;
                s.yes_now = s.yes_now.checked_sub(*yes)?;
                s.no_now = s.no_now.checked_sub(*no)?;
            }
            _ => {}
        }
    }
    Some(s)
}

/// A match from the side of one wallet. The contract never matches a wallet with itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TradeOf {
    pub buys: bool,
    pub yes: bool,
    pub cents: u8,
    pub usdc: u128,
    pub fee: u128,
}

pub fn trade_of(m: &Match, wallet: Address) -> Option<TradeOf> {
    let cents = |yes: bool| if yes { m.yes_cents() } else { 100 - m.yes_cents() };
    if m.maker == wallet {
        return Some(TradeOf { buys: m.maker_buys, yes: m.maker_yes, cents: m.cents, usdc: m.maker_usdc(), fee: 0 });
    }
    let (buys, yes) = (m.taker_buys, m.taker_yes);
    (m.taker == wallet).then(|| TradeOf { buys, yes, cents: cents(yes), usdc: m.taker_usdc(), fee: m.fee })
}

/// How far this server is.
pub(crate) struct Reading {
    /// Blocks in the next question. Held while reading, so one task reads at a time.
    blocks: tokio::sync::Mutex<u64>,
    /// When the newest block was asked for that everything is read up to, by the clock of the store.
    reached: Mutex<Option<Duration>>,
    /// Blocks the reading that runs now still has in front of it. `None` before it asked Arc, and when none runs.
    pub(crate) left: watch::Sender<Option<u64>>,
}

impl Default for Reading {
    fn default() -> Self {
        Self { blocks: tokio::sync::Mutex::new(MOST_BLOCKS), reached: Mutex::new(None), left: watch::Sender::new(None) }
    }
}

impl<S: Store, C: Chain> Service<S, C> {
    /// Reads on from the last block that was read to the newest one. What is read stays, also when it stops halfway.
    /// Matching never waits for this.
    ///
    /// Only the first question comes at once. The others wait a moment, because Arc's node refuses many in a row.
    pub async fn read_history(&self) -> Result<(), WorkError> {
        let mut blocks = self.reading.blocks.lock().await;
        let first = self.settings().first_block;
        let mut from = first.max(self.store.history_next().await?.saturating_sub(AGAIN));
        // The time before this may be from before a pause.
        self.look_at_clock().await;
        let pause = self.settings().between_ranges;
        let (mut wait, mut too_often) = (Duration::ZERO, 0);
        loop {
            tokio::time::sleep(wait).await;
            wait = pause;
            // Before the question: the program can stand still between it and the end of this.
            let asked = self.clock.now();
            // Asked again after a refusal: a node that does not answer at all ends it here.
            let head = self.chain.head().await?;
            if head < from {
                return Err(ChainError("a node that is behind".to_owned()).into());
            }
            self.reading.left.send_replace(Some(head - from));
            let to = head.min(from + *blocks - 1);
            let events = match self.chain.events(from, to).await {
                Ok(events) => events,
                Err(EventsError::TooOften) if too_often < TOO_OFTEN => {
                    too_often += 1;
                    wait = pause * 2u32.pow(too_often);
                    continue;
                }
                Err(_) if *blocks > 1 => {
                    *blocks = (*blocks / 4).max(1);
                    too_often = 0;
                    continue;
                }
                Err(EventsError::TooOften) => return Err(ChainError("asked too often".to_owned()).into()),
                Err(EventsError::Other(e)) => return Err(e.into()),
            };
            too_often = 0;
            self.look_at_cancelled(&events).await?;
            let kept = events.into_iter().filter(|e| !matches!(e.what, What::Cancelled { .. } | What::AllCancelled { .. }));
            if !self.store.add_events(from, to, kept.collect()).await? {
                return Err(ChainError("a gap between the blocks".to_owned()).into());
            }
            *blocks = (*blocks * 2).min(MOST_BLOCKS);
            if to == head {
                *self.reading.reached.lock().unwrap_or_else(PoisonError::into_inner) = asked;
                return Ok(());
            }
            from = to + 1;
        }
    }

    /// How long ago everything was read. `None`: never since this server started, or the time is not known.
    pub fn history_age(&self) -> Option<Duration> {
        self.reading.reached.lock().unwrap_or_else(PoisonError::into_inner).and_then(|at| self.clock.age(at))
    }

    pub fn history_known(&self) -> bool {
        self.history_age().is_some_and(|age| age < self.settings().good_for)
    }

    /// A wallet can cancel on Arc without us. Arc is asked about the orders themselves, so an old event does nothing.
    async fn look_at_cancelled(&self, events: &[Event]) -> Result<(), WorkError> {
        for e in events {
            let orders = match e.what {
                What::Cancelled { order } => self.store.order(order).await?.into_iter().collect(),
                What::AllCancelled { wallet } => self.store.wallet_orders(wallet, u64::MAX).await?,
                _ => Vec::new(),
            };
            for r in orders.iter().filter(|r| r.closed.is_none()) {
                self.read_back(r).await?;
            }
        }
        Ok(())
    }
}
