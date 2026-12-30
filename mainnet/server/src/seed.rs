//! What a market must be to go on the list, and markets from a file on this computer. `listing.rs` adds one by a request.

use probex_core::{LAUNCH_FEE_BPS, Market, Terms};
use serde::{Deserialize, Serialize};

use crate::store::Store;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MarketFile {
    pub markets: Vec<Entry>,
}

/// One market. Times are seconds; the rest of the numbers are whole units of USDC.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    pub category: String,
    pub question: String,
    pub rule: String,
    pub if_unclear: String,
    pub source_name: String,
    pub source_url: String,
    pub trading_ends: u64,
    pub close_time: u64,
    pub cancel_time: u64,
    pub dispute_window: u64,
    pub bond: u64,
}

const DAY: u64 = 86_400;

/// Why a market cannot be used: a code for the pages, and words for whoever wrote the file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Problem {
    pub code: &'static str,
    pub why: &'static str,
}

impl Entry {
    /// The market of the contract and its words, or why it cannot be used. The same rules as `_openMarket` in the contract,
    /// so a market that nobody could ever trade is not shown.
    pub fn build(self, now: u64) -> Result<(Market, Terms), Problem> {
        let terms = Terms {
            category: self.category,
            question: self.question,
            rule: self.rule,
            if_unclear: self.if_unclear,
            source_name: self.source_name,
            source_url: self.source_url,
        };
        let refuse = |code, why| Err(Problem { code, why });
        if let Some(why) = terms.problem() {
            return refuse("bad_words", why);
        }
        if self.trading_ends > self.close_time || self.close_time > now + 366 * DAY {
            return refuse("bad_times", "trading must end by the close, and the close be within 366 days");
        }
        if !(DAY..=7 * DAY).contains(&self.dispute_window) {
            return refuse("bad_dispute_window", "the time to dispute must be 1 to 7 days");
        }
        if !(25_000_000..=500_000_000).contains(&self.bond) {
            return refuse("bad_bond", "the bond must be 25 to 500 USDC");
        }
        // A day to propose, the time to dispute, and two days for the ruling.
        let earliest = self.close_time + 3 * DAY + self.dispute_window;
        if !(earliest..=self.close_time + 30 * DAY).contains(&self.cancel_time) {
            return refuse(
                "bad_cancel_time",
                "the cancel time must be 3 days and the time to dispute after the close, and at most 30 days",
            );
        }
        let market = Market {
            termsHash: terms.hash(),
            tradingEnds: self.trading_ends,
            closeTime: self.close_time,
            cancelTime: self.cancel_time,
            disputeWindow: self.dispute_window,
            bond: self.bond.into(),
            feeBps: LAUNCH_FEE_BPS,
        };
        Ok((market, terms))
    }
}

pub fn read(json: &str) -> Result<MarketFile, String> {
    serde_json::from_str(json).map_err(|e| format!("the market file cannot be read: {e}"))
}

/// Puts every market on the list. One bad market stops all of it, so a mistake is seen at once.
pub async fn load<S: Store>(store: &S, file: MarketFile, now: u64) -> Result<usize, String> {
    let build = |m: Entry| {
        let question = m.question.clone();
        m.build(now).map_err(|p| format!("\"{question}\": {}", p.why))
    };
    let built = file.markets.into_iter().map(build).collect::<Result<Vec<_>, _>>()?;
    let count = built.len();
    for (market, terms) in built {
        let id = probex_core::market_id(&market);
        store.add_market(id, market, Some(terms)).await.map_err(|e| e.to_string())?;
    }
    Ok(count)
}
