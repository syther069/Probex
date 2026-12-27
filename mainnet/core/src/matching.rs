use std::cmp::Reverse;

use crate::{LOT, Order};

/// An order that waits, with what is left of it. `seq` is its place in the line.
#[derive(Clone, Debug)]
pub struct Waiting {
    pub order: Order,
    pub left: u128,
    pub seq: u64,
}

/// One waiting order met by the newer one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fill {
    /// Its index in the list of waiting orders.
    pub waiting: usize,
    pub amount: u128,
    pub taker_usdc: u128,
    pub maker_usdc: u128,
    /// Paid by the newer order, on top when it buys and out of the money when it sells.
    pub fee: u128,
}

/// USDC units for an amount of whole steps. Exact, and it cannot overflow.
pub const fn cost(amount: u128, cents: u8) -> u128 {
    amount / 100 * cents as u128
}

/// Rounds up to the next unit, so neither trader gains from rounding.
pub const fn fee_of(usdc: u128, fee_bps: u16) -> u128 {
    let bps = fee_bps as u128;
    usdc / 10_000 * bps + (usdc % 10_000 * bps).div_ceil(10_000)
}

/// What the newer order pays or gets per token when it meets a waiting one, or `None` when they do not match.
fn taker_cents(taker: &Order, maker: &Order) -> Option<u8> {
    if taker.wallet == maker.wallet || (taker.yes == maker.yes) == (taker.buy == maker.buy) {
        return None;
    }
    let cents = if taker.yes == maker.yes { maker.priceCents } else { 100u8.checked_sub(maker.priceCents)? };
    let good = if taker.buy { cents <= taker.priceCents } else { cents >= taker.priceCents };
    good.then_some(cents)
}

/// Whether a newer order matches a waiting one.
pub fn crosses(taker: &Order, maker: &Order) -> bool {
    taker_cents(taker, maker).is_some()
}

/// Fills a newer order against the waiting ones: the best price for it first, then the oldest, each at the waiting order's
/// price. A new pair fills up to `room`, the USDC that may still be locked, in whole steps. Tokens and USDC of the wallets
/// are not looked at here.
pub fn match_order(taker: &Order, amount: u128, waiting: &[Waiting], fee_bps: u16, mut room: u128) -> Vec<Fill> {
    let mut queue: Vec<(u8, u64, usize)> = waiting
        .iter()
        .enumerate()
        .filter(|(_, w)| w.left > 0)
        .filter_map(|(i, w)| Some((taker_cents(taker, &w.order)?, w.seq, i)))
        .collect();
    if taker.buy {
        queue.sort_unstable();
    } else {
        queue.sort_unstable_by_key(|&(cents, seq, i)| (Reverse(cents), seq, i));
    }
    let mut left = amount;
    let mut fills = Vec::new();
    for (cents, _, i) in queue {
        let w = &waiting[i];
        let mut amount = left.min(w.left);
        let pair = w.order.yes != taker.yes;
        if pair && taker.buy {
            amount = amount.min(room - room % LOT);
            room -= amount;
        }
        if amount == 0 {
            if left == 0 {
                break;
            }
            continue;
        }
        left -= amount;
        let taker_usdc = cost(amount, cents);
        let maker_usdc = cost(amount, w.order.priceCents);
        fills.push(Fill { waiting: i, amount, taker_usdc, maker_usdc, fee: fee_of(taker_usdc, fee_bps) });
    }
    fills
}
