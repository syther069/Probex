//! After the database was put back to an earlier moment.
//!
//! What an order has filled and who holds what is read from Arc again. But an order that its wallet cancelled here since that
//! moment would wait again, and it is still signed. So the owner closes every order that waits, before anything is matched.

use alloy::primitives::B256;

use crate::chain::{Chain, ChainError};
use crate::service::Service;
use crate::store::{Closed, Store, StoreError};

/// Why nothing was closed. The server does not start then.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CloseError {
    /// The moment has not come yet, so orders that nobody has placed would be meant too.
    Future {
        now: u64,
    },
    /// So many orders would be closed, and matches are not paused on Arc.
    NotPaused(usize),
    Store(StoreError),
    Arc(ChainError),
}

impl std::fmt::Display for CloseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Future { now } => write!(f, "EXCHANGE_CLOSE_ORDERS_BEFORE is in the future. On Arc it is {now} now"),
            Self::NotPaused(n) => write!(
                f,
                "EXCHANGE_CLOSE_ORDERS_BEFORE would close {n} waiting orders, and that only happens while the exchange is paused. \
                 Pause it, or take the setting away"
            ),
            Self::Store(e) => e.fmt(f),
            Self::Arc(e) => e.fmt(f),
        }
    }
}
impl std::error::Error for CloseError {}
impl From<StoreError> for CloseError {
    fn from(e: StoreError) -> Self {
        Self::Store(e)
    }
}
impl From<ChainError> for CloseError {
    fn from(e: ChainError) -> Self {
        Self::Arc(e)
    }
}

impl<S: Store, C: Chain> Service<S, C> {
    /// Closes every waiting order that was placed before this moment (Arc's time in seconds), as if its wallet had cancelled
    /// it. Returns how many. Doing it again finds nothing, so a setting that stays there does no harm.
    ///
    /// Only while matches are paused on Arc: that is a second thing the owner has to do, and no other server can match one of
    /// these orders meanwhile.
    pub async fn close_orders_before(&self, moment: u64) -> Result<usize, CloseError> {
        let now = self.chain.now().await?;
        if moment > now {
            return Err(CloseError::Future { now });
        }
        let mut old = Vec::new();
        for (id, _) in self.store.all_markets().await? {
            old.extend(self.store.open_orders(id).await?.into_iter().filter(|r| r.placed_at < moment));
        }
        // There is no market with this id, so only the pause of the whole exchange counts.
        if !old.is_empty() && !self.chain.market(B256::ZERO).await?.paused {
            return Err(CloseError::NotPaused(old.len()));
        }
        for r in &old {
            self.store.update(r.hash, r.filled, Some(Closed::Cancelled)).await?;
        }
        Ok(old.len())
    }
}
