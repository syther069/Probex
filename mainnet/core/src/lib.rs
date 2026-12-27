//! The rules of the Probex exchange: orders, their hashes and signatures, matching, rounding and fees. Whole numbers only, no
//! network and no storage, so the server and the browser share it. `test/exchange/examples.json` holds the same rules as examples.

mod matching;
mod orders;

pub use alloy_primitives;
pub use alloy_sol_types::{self, Eip712Domain, SolStruct};
pub use matching::{Fill, Waiting, cost, crosses, fee_of, match_order};
pub use orders::{
    Cancel, Exchange, Market, Order, Refusal, cancel_digest, check_order, domain, market_id, order_digest, order_hash, signer_of,
};

/// Orders come in steps of 0.01 token, so a price times an amount is always a whole USDC unit.
pub const LOT: u128 = 10_000;
