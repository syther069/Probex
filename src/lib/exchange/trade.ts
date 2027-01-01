/** The money maths of an order, the same whole-number rules as mainnet/core/src/matching.rs. Pure. */
import type { Book, ExchangeMarket, ExchangeRules, Level, OrderView, WalletView } from './types';
import { amountText } from './words';

export type Token = 'YES' | 'NO';
export type Side = { buy: boolean; yes: boolean };

/** Orders come in steps of 0.01 token. */
export const LOT = 10_000n;
/** The most waiting orders one transaction meets, so the most units of rounding a fee can have. */
const MOST_MATCHES = 20n;

export const cost = (amount: bigint, cents: number): bigint => amount / 100n * BigInt(cents);
export const feeOf = (usdc: bigint, bps: number): bigint => (usdc * BigInt(bps) + 9_999n) / 10_000n;
const least = (a: bigint, b: bigint): bigint => (a < b ? a : b);

/**
 * Tokens for an amount of USDC, in whole steps and never for more than it. One case goes up instead: when rounding down would
 * leave just less than the smallest order, as with 0.10 USDC at 37 cents.
 */
export function tokensFor(usdc: bigint, cents: number, smallest: bigint): bigint {
  const tokens = usdc / cost(LOT, cents) * LOT;
  return usdc >= smallest && cost(tokens, cents) < smallest ? tokens + LOT : tokens;
}

/** What the wallet must have ready for a buy: price, highest fee, and the rounding of the fee. The server counts the same. */
export const mostItTakes = (amount: bigint, cents: number, feeBps: number): bigint =>
  cost(amount, cents) + feeOf(cost(amount, cents), feeBps) + least(amount / LOT, MOST_MATCHES);

/** The price of the best waiting order for this side, in cents of its own token; null when nobody waits. */
export function bestCents(book: Book, { buy, yes }: Side): number | null {
  const level = buy === yes ? book.asks[0] : book.bids[0];
  return level ? (yes ? level.cents : 100 - level.cents) : null;
}

/** The middle of the two best waiting orders, 0 to 1. Only when both sides wait: one side alone is an offer, not a price. */
export function yesPrice({ bids, asks }: Book): number | null {
  return bids[0] && asks[0] ? (bids[0].cents + asks[0].cents) / 200 : null;
}

/** Takes the visitor's own waiting orders out of the book: a wallet never matches itself. */
export function withoutOwn(book: Book, own: OrderView[]): Book {
  const left = (levels: Level[], asks: boolean) => levels.flatMap(({ cents, amount }) => {
    const mine = own.filter((o) => o.state === 'waiting' && (o.buy !== o.yes) === asks && (o.yes ? o.priceCents : 100 - o.priceCents) === cents)
      .reduce((sum, o) => sum + o.amount - o.filled, 0n);
    return amount > mine ? [{ cents, amount: amount - mine }] : [];
  });
  return { bids: left(book.bids, false), asks: left(book.asks, true) };
}

export type Preview = {
  tokens: bigint;
  /** At the price of the order: what a buyer pays at most, what a seller gets at least, before the fee. */
  usdc: bigint;
  /** The most the fee can be. Only the part that is matched at once pays one. */
  fee: bigint;
  /** What waits on the other side right now at this price or better, and its USDC. Another order can be faster. */
  now: bigint;
  nowUsdc: bigint;
};

export function previewOrder(side: Side, tokens: bigint, cents: number, book: Book, feeBps: number): Preview {
  let left = tokens; let nowUsdc = 0n;
  for (const level of side.buy === side.yes ? book.asks : book.bids) {
    const price = side.yes ? level.cents : 100 - level.cents;
    if (left === 0n || (side.buy ? price > cents : price < cents)) break;
    const take = least(left, level.amount);
    left -= take; nowUsdc += cost(take, price);
  }
  const usdc = cost(tokens, cents);
  // A seller can get more than the price, and then the fee is on more.
  const highest = side.buy ? usdc : nowUsdc + cost(left, cents);
  return { tokens, usdc, fee: feeOf(highest, feeBps), now: tokens - left, nowUsdc };
}

/** Why this order cannot be placed, or null. The server checks all of it again. */
export function orderProblem({ side, tokens, cents, market, rules, wallet, unit = 'USDC' }: {
  side: Side; tokens: bigint; cents: number | null; market: Pick<ExchangeMarket, 'trading' | 'paused' | 'feeBps'>; rules: ExchangeRules; wallet: WalletView | null; unit?: string;
}): string | null {
  const usdc = (v: bigint) => `${Number(v / 10_000n) / 100} ${unit}`;
  if (market.paused) return 'Trading on this market is paused. You keep what you hold.';
  if (!market.trading) return 'Trading on this market has ended.';
  if (cents === null) return 'Enter a price from 1 to 99 cents, without decimals.';
  if (tokens === 0n) return null;
  const token = side.yes ? 'YES' : 'NO';
  if (!side.buy) {
    if (!wallet) return null;
    const free = (side.yes ? wallet.yes - wallet.yesOffered : wallet.no - wallet.noOffered);
    if (tokens > free) return `You can sell ${Number(free / 10_000n) / 100} ${token}. ${wallet.yesOffered + wallet.noOffered > 0n ? 'The rest is already in a sale of yours that waits.' : ''}`.trim();
  } else {
    const price = cost(tokens, cents);
    if (price < rules.minBuy) return `The smallest buy is ${amountText(rules.minBuy, unit)}.`;
    if (price > rules.orderLimit) return `One order can be for up to ${usdc(rules.orderLimit)}.`;
    if (!wallet) return null;
    if (wallet.boughtToday + price > rules.maxBuysADay) return `A wallet can buy for up to ${usdc(rules.maxBuysADay)} in 24 hours. This one can still buy for ${usdc(rules.maxBuysADay > wallet.boughtToday ? rules.maxBuysADay - wallet.boughtToday : 0n)}.`;
    const need = wallet.needed + mostItTakes(tokens, cents, market.feeBps);
    if (need > wallet.usdc) return `You have ${usdc(wallet.usdc)}${wallet.needed > 0n ? `, and your waiting orders need up to ${usdc(wallet.needed)} of it` : ''}. This order can take up to ${usdc(need - wallet.needed + 9_999n)} with the fee.`;
  }
  return wallet && wallet.openOrders >= rules.maxOpenOrders ? `You have ${rules.maxOpenOrders} waiting orders, which is the most. Cancel one first.` : null;
}
