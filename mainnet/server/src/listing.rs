//! Adding a market, and taking one off the list, by a request that the owner signs. The wallet that may propose results on the
//! contract (`PROPOSER_ROLE`, asked of Arc each time) decides what is listed too. No password and no key of this server.
//!
//! The signature is EIP-712 with the domain of the orders, so it counts for one chain and one exchange, for exactly these words
//! and numbers, and only until `validUntil`. The contract does not know these two types: there they are worth nothing.

use alloy::primitives::{Address, B256, Bytes};
use alloy::sol;
use alloy::sol_types::{Eip712Domain, SolStruct};
use probex_core::{LAUNCH_FEE_BPS, market_id};

use crate::chain::{Chain, ChainError, MarketStatus};
use crate::seed::Entry;
use crate::service::Service;
use crate::store::{Added, Job, Store, StoreError};

sol! {
    #[derive(Debug, PartialEq, Eq)]
    struct AddMarket {
        string category;
        string question;
        string rule;
        string ifUnclear;
        string sourceName;
        string sourceUrl;
        uint64 tradingEnds;
        uint64 closeTime;
        uint64 cancelTime;
        uint64 disputeWindow;
        uint128 bond;
        uint16 feeBps;
        uint64 validUntil;
    }

    #[derive(Debug, PartialEq, Eq)]
    struct HideMarket {
        bytes32 marketId;
        uint64 validUntil;
    }
}

/// Seconds a signature may be good for, at most.
pub const MOST_VALID: u64 = 3_600;

/// Who signed, until when it counts, and the signature.
#[derive(Clone, Debug)]
pub struct Signature {
    pub wallet: Address,
    pub valid_until: u64,
    pub bytes: Bytes,
}

/// Why nothing changed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ListError {
    /// The setting for these requests is off.
    Off,
    /// The words or numbers of a new market cannot be used. The code says which.
    Bad(&'static str),
    Expired,
    /// It would count for more than an hour.
    ValidTooLong,
    /// The wallet does not have the role on the contract.
    NotProposer,
    BadSignature,
    /// This very market was hidden before. That is for good: an old signature must not bring it back.
    WasHidden,
    /// People have tokens in it.
    HasMatches,
    /// A match is on its way, or another server is sending. Try again.
    Busy,
    Store(StoreError),
    Arc(ChainError),
}

impl From<StoreError> for ListError {
    fn from(e: StoreError) -> Self {
        Self::Store(e)
    }
}
impl From<ChainError> for ListError {
    fn from(e: ChainError) -> Self {
        Self::Arc(e)
    }
}

pub fn add_digest(e: &Entry, fee_bps: u16, valid_until: u64, domain: &Eip712Domain) -> B256 {
    AddMarket {
        category: e.category.clone(),
        question: e.question.clone(),
        rule: e.rule.clone(),
        ifUnclear: e.if_unclear.clone(),
        sourceName: e.source_name.clone(),
        sourceUrl: e.source_url.clone(),
        tradingEnds: e.trading_ends,
        closeTime: e.close_time,
        cancelTime: e.cancel_time,
        disputeWindow: e.dispute_window,
        bond: e.bond.into(),
        feeBps: fee_bps,
        validUntil: valid_until,
    }
    .eip712_signing_hash(domain)
}

pub fn hide_digest(market: B256, valid_until: u64, domain: &Eip712Domain) -> B256 {
    HideMarket { marketId: market, validUntil: valid_until }.eip712_signing_hash(domain)
}

impl<S: Store, C: Chain> Service<S, C> {
    /// Puts a market on the list, with the checks of the market file. True when it is new; the same one again changes nothing.
    pub async fn add_signed_market(&self, entry: Entry, fee_bps: u16, by: &Signature) -> Result<(B256, bool), ListError> {
        if !self.settings().market_requests {
            return Err(ListError::Off);
        }
        let now = self.chain.now().await?;
        let digest = add_digest(&entry, fee_bps, by.valid_until, self.domain());
        // The words are still signed in the form they came in; `build` refuses them, it never changes them.
        let (market, terms) = entry.build(now).map_err(|p| ListError::Bad(p.code))?;
        if fee_bps != LAUNCH_FEE_BPS {
            return Err(ListError::Bad("bad_fee"));
        }
        if now >= market.tradingEnds {
            return Err(ListError::Bad("trading_ended"));
        }
        self.check_proposer(digest, now, by).await?;
        let id = market_id(&market);
        match self.store.add_market(id, market, Some(terms)).await? {
            Added::New => Ok((id, true)),
            Added::AlreadyThere => Ok((id, false)),
            Added::Hidden => Err(ListError::WasHidden),
        }
    }

    /// Takes a market off the list for good and closes its waiting orders, only when it never had a match. True when it was on
    /// the list. The words of a market never change: a mistake is hidden, and a new market is added.
    pub async fn hide_signed_market(&self, id: B256, by: &Signature) -> Result<bool, ListError> {
        if !self.settings().market_requests {
            return Err(ListError::Off);
        }
        let now = self.chain.now().await?;
        self.check_proposer(hide_digest(id, by.valid_until, self.domain()), now, by).await?;
        // With the turn no other server can write down or send a match meanwhile.
        let me = self.next_name();
        let mut looks = 0;
        while !self.store.take_turn(me, self.settings().turn).await? {
            looks += 1;
            if looks > self.settings().looks {
                return Err(ListError::Busy);
            }
            tokio::time::sleep(self.settings().pause).await;
        }
        let result = self.hide(me, id).await;
        self.store.end_turn(me).await?;
        result
    }

    async fn hide(&self, me: u64, id: B256) -> Result<bool, ListError> {
        if self.store.market(id).await?.is_none() {
            return Ok(false);
        }
        let under_way = self.store.pending().await?.map(|p| p.job);
        if matches!(under_way, Some(Job::Match { market, .. } | Job::PayOut { market, .. }) if market == id) {
            return Err(ListError::Busy);
        }
        // Arc knows every match. The list knows it too when the node that answers is a moment behind.
        if self.chain.market(id).await?.status != MarketStatus::New || !self.store.traders(id).await?.is_empty() {
            return Err(ListError::HasMatches);
        }
        if self.store.hide_market(me, id).await? { Ok(true) } else { Err(ListError::Busy) }
    }

    /// The role first, so a wallet of somebody else is never called.
    async fn check_proposer(&self, digest: B256, now: u64, by: &Signature) -> Result<(), ListError> {
        if now >= by.valid_until {
            return Err(ListError::Expired);
        }
        if by.valid_until - now > MOST_VALID {
            return Err(ListError::ValidTooLong);
        }
        if !self.chain.is_proposer(by.wallet).await? {
            return Err(ListError::NotProposer);
        }
        if !self.signed(by.wallet, digest, &by.bytes).await? {
            return Err(ListError::BadSignature);
        }
        Ok(())
    }
}
