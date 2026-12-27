//! Random order streams against a second matcher that was written another way: it looks through all waiting orders again for
//! every single step of 0.01 token, and never sorts.
use alloy_primitives::{Address, B256, U256};
use probex_core::{Fill, LAUNCH_FEE_BPS, LOT, Order, Refusal, Waiting, check_order, cost, fee_of, match_order};

/// A small fixed random source, so a failure can be repeated.
struct Dice(u64);
impl Dice {
    fn roll(&mut self, n: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % n
    }
}

fn wallet(i: u64) -> Address {
    Address::from_word(B256::from(U256::from(i + 1)))
}

/// What the newer order pays per token here (or gets), or nothing when the two do not match.
fn price_for(taker: &Order, maker: &Order) -> Option<u8> {
    if taker.wallet == maker.wallet {
        return None;
    }
    let cents = if taker.yes == maker.yes {
        if taker.buy == maker.buy {
            return None;
        }
        maker.priceCents
    } else {
        if taker.buy != maker.buy {
            return None;
        }
        100 - maker.priceCents
    };
    let good = if taker.buy { cents <= taker.priceCents } else { cents >= taker.priceCents };
    good.then_some(cents)
}

fn slow(taker: &Order, amount: u128, waiting: &[Waiting], fee_bps: u16, mut room: u128) -> Vec<Fill> {
    let mut left: Vec<u128> = waiting.iter().map(|w| w.left).collect();
    let mut order_of: Vec<(usize, u128)> = Vec::new();
    for _ in 0..amount / LOT {
        let mut best: Option<(usize, u8)> = None;
        for (i, w) in waiting.iter().enumerate() {
            let new_pair = taker.buy && w.order.yes != taker.yes;
            if left[i] < LOT || (new_pair && room < LOT) {
                continue;
            }
            let Some(cents) = price_for(taker, &w.order) else { continue };
            let better = match best {
                None => true,
                Some((b, c)) if c == cents => w.seq < waiting[b].seq,
                Some((_, c)) => (cents < c) == taker.buy,
            };
            if better {
                best = Some((i, cents));
            }
        }
        let Some((i, _)) = best else { break };
        left[i] -= LOT;
        if taker.buy && waiting[i].order.yes != taker.yes {
            room -= LOT;
        }
        match order_of.last_mut() {
            Some((last, sum)) if *last == i => *sum += LOT,
            _ => order_of.push((i, LOT)),
        }
    }
    order_of
        .into_iter()
        .map(|(i, amount)| {
            let maker = &waiting[i].order;
            let taker_usdc = amount / 100 * u128::from(price_for(taker, maker).expect("it matched"));
            Fill {
                waiting: i,
                amount,
                taker_usdc,
                maker_usdc: amount / 100 * u128::from(maker.priceCents),
                fee: (taker_usdc * u128::from(fee_bps)).div_ceil(10_000),
            }
        })
        .collect()
}

#[test]
fn both_matchers_agree_on_random_streams_and_nothing_is_made_or_lost() {
    let mut dice = Dice(0x9E37_79B9_7F4A_7C15);
    let (mut fills_seen, mut partly, mut at_limit) = (0u32, 0u32, 0u32);
    for _ in 0..150 {
        let limit = u128::from(dice.roll(400)) * 1_000_000 + u128::from(dice.roll(10_000));
        let fee_bps = u16::try_from(dice.roll(201)).expect("small");
        let mut waiting: Vec<Waiting> = Vec::new();
        let mut pairs = 0u128;
        // Seen from outside: USDC all wallets paid in, less what they got back.
        let (mut paid, mut fees) = (0i128, 0u128);
        for seq in 0..60 {
            let order = Order {
                wallet: wallet(dice.roll(5)),
                marketId: B256::ZERO,
                buy: dice.roll(5) > 1,
                yes: dice.roll(2) == 0,
                priceCents: u8::try_from(30 + dice.roll(41)).expect("small"),
                amount: u128::from(1 + dice.roll(3_000)) * LOT,
                maxFeeBps: 200,
                expiry: u64::MAX,
                epoch: 0,
                salt: U256::from(seq),
            };
            let room = limit.saturating_sub(pairs);
            let fills = match_order(&order, order.amount, &waiting, fee_bps, room);
            assert_eq!(fills, slow(&order, order.amount, &waiting, fee_bps, room));
            let mut left = order.amount;
            for f in &fills {
                let maker = &waiting[f.waiting].order;
                assert!(f.amount > 0 && f.amount.is_multiple_of(LOT) && f.amount <= left && f.amount <= waiting[f.waiting].left);
                assert_ne!(maker.wallet, order.wallet);
                let whole = |x: u128| i128::try_from(x).expect("fits");
                paid += if order.buy { whole(f.taker_usdc + f.fee) } else { whole(f.fee) - whole(f.taker_usdc) };
                paid += if maker.buy { whole(f.maker_usdc) } else { -whole(f.maker_usdc) };
                // Never worse than signed.
                let signed = f.amount / 100 * u128::from(order.priceCents);
                assert!(if order.buy { f.taker_usdc <= signed } else { f.taker_usdc >= signed });
                if maker.yes != order.yes {
                    // Sales here can end more pairs than exist: tokens are not this function's business. Count only what can be.
                    pairs = if order.buy { pairs + f.amount } else { pairs.saturating_sub(f.amount) };
                    assert_eq!(f.taker_usdc + f.maker_usdc, f.amount, "a pair is always 1 USDC");
                    paid += if order.buy { -whole(f.amount) } else { whole(f.amount) };
                } else {
                    assert_eq!(f.taker_usdc, f.maker_usdc);
                }
                fees += f.fee;
                left -= f.amount;
                waiting[f.waiting].left -= f.amount;
                partly += u32::from(waiting[f.waiting].left > 0);
                fills_seen += 1;
            }
            assert!(!order.buy || fills.is_empty() || pairs <= limit.max(pairs.min(limit)));
            assert_eq!(paid, i128::try_from(fees).expect("fits"), "apart from the pairs, only the fee is left over");
            at_limit += u32::from(room < LOT);
            waiting.push(Waiting { order, left, seq });
        }
    }
    assert!(fills_seen > 2_000 && partly > 200 && at_limit > 200, "{fills_seen} {partly} {at_limit}");
}

#[test]
fn the_fee_rounds_up_and_never_past_one_unit() {
    assert_eq!([fee_of(0, 50), fee_of(100, 50), fee_of(200, 50), fee_of(201, 50), fee_of(9_900, 50)], [0, 1, 1, 2, 50]);
    assert_eq!(fee_of(123_456, 0), 0);
}

/// The launch fee needs no rounding: splitting an order into many fills costs exactly the same.
#[test]
fn the_launch_fee_is_one_percent_to_the_unit() {
    assert_eq!(LAUNCH_FEE_BPS, 100);
    for cents in 1..=99 {
        let one = fee_of(cost(LOT, cents), LAUNCH_FEE_BPS);
        assert_eq!(one, u128::from(cents));
        for steps in [2, 3, 7, 101, 9_999] {
            assert_eq!(fee_of(cost(steps * LOT, cents), LAUNCH_FEE_BPS), steps * one);
        }
    }
}

#[test]
fn an_order_is_checked_like_the_contract_checks_it() {
    let good = Order {
        wallet: wallet(0),
        marketId: B256::repeat_byte(7),
        buy: true,
        yes: true,
        priceCents: 40,
        amount: 250_000_000,
        maxFeeBps: 50,
        expiry: 100,
        epoch: 3,
        salt: U256::ZERO,
    };
    let check = |o: &Order| check_order(o, B256::repeat_byte(7), 100_000_000, 99, 3);
    assert_eq!(check(&good), Ok(()));
    let bad = |change: fn(&mut Order)| {
        let mut o = good.clone();
        change(&mut o);
        check(&o)
    };
    assert_eq!(bad(|o| o.marketId = B256::ZERO), Err(Refusal::WrongMarket));
    assert_eq!(bad(|o| o.priceCents = 0), Err(Refusal::BadPrice));
    assert_eq!(bad(|o| o.priceCents = 100), Err(Refusal::BadPrice));
    assert_eq!(bad(|o| o.amount = 0), Err(Refusal::BadAmount));
    assert_eq!(bad(|o| o.amount += 1), Err(Refusal::BadAmount));
    assert_eq!(bad(|o| o.amount += LOT), Err(Refusal::TooLarge));
    assert_eq!(bad(|o| o.expiry = 99), Err(Refusal::Expired));
    assert_eq!(bad(|o| o.epoch = 4), Err(Refusal::Cancelled));
    // The limit per order is for buys only, and nothing overflows.
    assert_eq!(bad(|o| (o.buy, o.amount) = (false, u128::MAX - u128::MAX % LOT)), Ok(()));
    assert_eq!(bad(|o| o.amount = u128::MAX - u128::MAX % LOT), Err(Refusal::TooLarge));
}
