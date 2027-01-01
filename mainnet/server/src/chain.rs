//! What the server asks of Arc. `evm.rs` asks the real one; the tests have one that fails on purpose.

use std::future::Future;

use alloy::primitives::{Address, B256, Bytes};

use crate::history::Event;
use crate::store::Signed;

/// Arc did not answer, or not in a way that can be used. A transaction that was being sent may or may not have arrived.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChainError(pub String);

impl std::fmt::Display for ChainError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Arc did not answer: {}", self.0)
    }
}
impl std::error::Error for ChainError {}

type Answer<T> = Result<T, ChainError>;

/// Why there are no events.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EventsError {
    /// The node got too many questions in a short time. The same one is fine a moment later.
    TooOften,
    /// Anything else, for example too many blocks at once.
    Other(ChainError),
}

impl From<ChainError> for EventsError {
    fn from(e: ChainError) -> Self {
        Self::Other(e)
    }
}

/// An order as the contract sees it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OnChain {
    /// `None`: cancelled there.
    pub filled: Option<u128>,
    /// The wallet's epoch now.
    pub epoch: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MarketStatus {
    /// Never matched, so the contract does not know it.
    New,
    Open,
    /// A result is proposed or disputed.
    Settling,
    Final(Outcome),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Yes,
    No,
    Cancelled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MarketNow {
    pub status: MarketStatus,
    pub locked: u128,
    /// Matches are stopped, here or everywhere.
    pub paused: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LimitsNow {
    pub order: u128,
    pub market: u128,
    pub total: u128,
    pub total_locked: u128,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Tokens {
    pub yes: u128,
    pub no: u128,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Funds {
    pub usdc: u128,
    /// What the wallet allows the exchange to take.
    pub approved: u128,
}

/// The USDC of the exchange and what it owes, all at the same block.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MoneyNow {
    pub held: u128,
    pub locked: u128,
    pub bonds: u128,
    /// Payments that USDC refused.
    pub kept: u128,
    pub fees: u128,
}

impl MoneyNow {
    /// The contract's `owed()`.
    pub fn owed(&self) -> u128 {
        self.locked + self.bonds + self.kept + self.fees
    }
}

/// The answer to a call that is only tried.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Trial {
    Works,
    /// The contract refused, with its error data.
    Reverts(Bytes),
}

pub trait Chain: Send + Sync {
    /// This program stood still. What is kept open to the node may be dead without a sign.
    fn after_pause(&self) {}

    /// The wallet that sends the matches and the payouts, and pays Arc's fees for them.
    fn operator(&self) -> Address;
    /// The time of the newest block, which is what the contract goes by.
    fn now(&self) -> impl Future<Output = Answer<u64>> + Send;
    fn order(&self, hash: B256, wallet: Address) -> impl Future<Output = Answer<OnChain>> + Send;
    fn market(&self, id: B256) -> impl Future<Output = Answer<MarketNow>> + Send;
    /// The time of the newest block and the state of all these markets, in their order. A node can answer it in one go: asked one
    /// by one, a page with many markets is more than Arc's public node allows (measured 1 January 2027).
    fn markets(&self, ids: &[B256]) -> impl Future<Output = Answer<(u64, Vec<MarketNow>)>> + Send
    where
        Self: Sync,
    {
        async move {
            let now = self.now().await?;
            let mut out = Vec::with_capacity(ids.len());
            for id in ids {
                out.push(self.market(*id).await?);
            }
            Ok((now, out))
        }
    }
    fn limits(&self) -> impl Future<Output = Answer<LimitsNow>> + Send;
    fn tokens(&self, market: B256, wallet: Address) -> impl Future<Output = Answer<Tokens>> + Send;
    fn funds(&self, wallet: Address) -> impl Future<Output = Answer<Funds>> + Send;
    /// Whether USDC moves at all. False when its issuer stopped it, and then nobody can pay.
    fn usdc_works(&self) -> impl Future<Output = Answer<bool>> + Send;
    /// Whether USDC would let the exchange take this much from the wallet now: balance, permission and blocked addresses.
    fn can_pay(&self, wallet: Address, usdc: u128) -> impl Future<Output = Answer<bool>> + Send;
    /// Asks a smart wallet whether it signed. False for a wallet without code.
    fn smart_wallet_signed(&self, wallet: Address, digest: B256, signature: &Bytes) -> impl Future<Output = Answer<bool>> + Send;

    /// Whether this wallet may propose results. It is also the one that adds and hides markets.
    fn is_proposer(&self, wallet: Address) -> impl Future<Output = Answer<bool>> + Send;

    /// Tries a call to the exchange as the operator, without sending it.
    fn try_call(&self, call: &Bytes) -> impl Future<Output = Answer<Trial>> + Send;
    /// How many transactions of the operator are done. The next one has this number.
    fn next_nonce(&self) -> impl Future<Output = Answer<u64>> + Send;
    /// Signs a transaction and does not send it. It pays more than `above`, so it can take the place of an earlier copy.
    fn sign(&self, call: &Bytes, nonce: u64, above: Option<u128>) -> impl Future<Output = Answer<Signed>> + Send;
    fn send(&self, raw: &Bytes) -> impl Future<Output = Answer<()>> + Send;

    /// USDC the exchange keeps for a wallet, because USDC refused a payment to it.
    fn unpaid(&self, wallet: Address) -> impl Future<Output = Answer<u128>> + Send;
    /// Read at one block: a match between two questions would look like missing USDC.
    fn money(&self) -> impl Future<Output = Answer<MoneyNow>> + Send;
    /// The number of the newest block.
    fn head(&self) -> impl Future<Output = Answer<u64>> + Send;
    /// The events of the exchange in these blocks, both ends included, in their order. An error when that is too much at once.
    fn events(&self, from: u64, to: u64) -> impl Future<Output = Result<Vec<Event>, EventsError>> + Send;
}
