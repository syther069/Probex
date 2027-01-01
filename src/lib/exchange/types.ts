/**
 * The exchange as the pages see it: the JSON of the Rust server (`mainnet/README.md`), read strictly. Amounts are whole units
 * as bigint. Safe for the browser.
 */
import { hashStruct, hashTypedData, keccak256, stringToHex, type Address, type Hex, type TypedDataDomain } from 'viem';

export const ORDER_TYPES = {
  Order: [
    { name: 'wallet', type: 'address' }, { name: 'marketId', type: 'bytes32' }, { name: 'buy', type: 'bool' }, { name: 'yes', type: 'bool' },
    { name: 'priceCents', type: 'uint8' }, { name: 'amount', type: 'uint128' }, { name: 'maxFeeBps', type: 'uint16' }, { name: 'expiry', type: 'uint64' },
    { name: 'epoch', type: 'uint64' }, { name: 'salt', type: 'uint256' },
  ],
} as const;
export const CANCEL_TYPES = { Cancel: [{ name: 'orderHash', type: 'bytes32' }] } as const;
const MARKET_TYPES = {
  Market: [
    { name: 'termsHash', type: 'bytes32' }, { name: 'tradingEnds', type: 'uint64' }, { name: 'closeTime', type: 'uint64' }, { name: 'cancelTime', type: 'uint64' },
    { name: 'disputeWindow', type: 'uint64' }, { name: 'bond', type: 'uint128' }, { name: 'feeBps', type: 'uint16' },
  ],
} as const;

export type ExchangeOrder = {
  wallet: Address; marketId: Hex; buy: boolean; yes: boolean; priceCents: number; amount: bigint; maxFeeBps: number;
  expiry: bigint; epoch: bigint; salt: bigint;
};

export const orderDomain = (rules: Pick<ExchangeRules, 'chainId' | 'exchange'>): TypedDataDomain =>
  ({ name: 'Probex Exchange', version: '1', chainId: rules.chainId, verifyingContract: rules.exchange });
export const orderHash = (order: ExchangeOrder): Hex => hashStruct({ primaryType: 'Order', types: ORDER_TYPES, data: order });
export const orderDigest = (order: ExchangeOrder, rules: Pick<ExchangeRules, 'chainId' | 'exchange'>): Hex =>
  hashTypedData({ domain: orderDomain(rules), types: ORDER_TYPES, primaryType: 'Order', message: order });

export type ExchangeRules = {
  chainId: number; exchange: Address; usdc: Address; minBuy: bigint; maxBuysADay: bigint; orderLimit: bigint; maxOpenOrders: number;
  /** The fee of a market that is added now, in hundredths of a percent. */
  launchFeeBps: number; now: number;
};
export type Level = { cents: number; amount: bigint };
export type Book = { bids: Level[]; asks: Level[] };
export type MarketTerms = { category: string; question: string; rule: string; ifUnclear: string; sourceName: string; sourceUrl: string };
export type ExchangeMarket = MarketTerms & {
  id: Hex; termsHash: Hex; termsText: string; tradingEnds: number; closeTime: number; cancelTime: number; disputeWindow: number; bond: bigint; feeBps: number;
  status: 'new' | 'open' | 'settling' | 'final'; outcome: 'yes' | 'no' | 'cancelled' | null; paused: boolean; trading: boolean; locked: bigint;
  book: Book; lastMatch: { yesCents: number; at: number } | null;
  /** USDC that changed hands, or null when the server did not see every match. */
  volume: bigint | null; now: number;
};
export type OrderState = 'waiting' | 'matched' | 'sent' | 'done' | 'closed';
export type Fill = { amount: bigint; cents: number; usdc: bigint; fee: bigint; at: number; tx: Hex | null };
export type OrderView = {
  hash: Hex; market: Hex; wallet: Address; buy: boolean; yes: boolean; priceCents: number; amount: bigint; filled: bigint;
  state: OrderState; reason: string | null; placedAt: number; expiry: number; fills: Fill[];
  /** The rest of what was signed: with it the wallet can cancel the order on Arc without our server. */
  maxFeeBps: number; epoch: bigint; salt: bigint;
};
export type WalletView = {
  wallet: Address; epoch: bigint; usdc: bigint; approved: bigint; needed: bigint; boughtToday: bigint; openOrders: number;
  yes: bigint; no: bigint; yesOffered: bigint; noOffered: bigint; orders: OrderView[];
};

/** One side of a market for one wallet. USDC is without the fees. */
export type SideSums = { bought: bigint; paid: bigint; sold: bigint; got: bigint; fees: bigint };
export type HistoryLine = {
  kind: 'buy' | 'sell' | 'merge' | 'payout'; yes: bigint; no: bigint; cents: number | null; usdc: bigint; fee: bigint;
  /** USDC refused this payout, and the exchange still keeps it for the wallet. */
  held: boolean; at: number; tx: Hex;
};
export type Holding = {
  market: ExchangeMarket; yes: bigint; no: bigint;
  /** Null while the server cannot explain the tokens by the events on Arc. */
  history: { yes: SideSums; no: SideSums; merged: bigint; paidOut: bigint; lines: HistoryLine[]; older: number } | null;
};
export type ExchangePortfolio = {
  wallet: Address; usdc: bigint; needed: bigint; held: bigint; complete: boolean; orders: OrderView[];
  /** Markets it traded in or has an open order in, the newest trade first. */
  markets: Holding[];
  otherMarkets: Hex[]; now: number;
};

export type Outcome = 'yes' | 'no' | 'cancelled';
type Moment = { at: number; tx: Hex };
/** How a market got its result. Without a proposal nobody settled it in time, and it was cancelled. */
export type Settlement = { market: Hex; proposed: (Moment & { outcome: Outcome }) | null; disputed: Moment | null; result: (Moment & { outcome: Outcome }) | null };
export type ExchangeNumbers = {
  markets: ExchangeMarket[];
  /** Null while the server has not read everything. */
  trading: {
    volume: bigint; matches: number; wallets: number; fees: bigint; days: { day: number; volume: bigint; matches: number }[];
    markets: { id: Hex; volume: bigint; matches: number; wallets: number }[]; otherMarkets: number;
  } | null;
  /** The USDC of the contract and the four parts of what it owes, at one block. Null when it could not be read. */
  money: { held: bigint; owed: bigint; locked: bigint; bonds: bigint; kept: bigint; fees: bigint } | null;
  settlements: Settlement[] | null; now: number;
};

/** The server's answer is not what this site knows. Nothing of it is shown. */
export class BadAnswer extends Error {}

type Raw = Record<string, unknown>;
const bad = (what: string): never => { throw new BadAnswer(what); };
export const object = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? v as Raw : bad('object'));
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : bad('list'));
export const text = (v: unknown): string => (typeof v === 'string' ? v : bad('text'));
export const flag = (v: unknown): boolean => (typeof v === 'boolean' ? v : bad('flag'));
export const int = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : bad('number'));
export const cents = (v: unknown): number => { const n = int(v); return n >= 1 && n <= 99 ? n : bad('price'); };
export const whole = (v: unknown): bigint => (typeof v === 'string' && /^\d{1,78}$/.test(v) ? BigInt(v) : bad('amount'));
export const hash = (v: unknown): Hex => (typeof v === 'string' && /^0x[0-9a-f]{64}$/.test(v) ? v as Hex : bad('hash'));
export const address = (v: unknown): Address => (typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v) ? v as Address : bad('address'));
export const one = <const T extends string>(v: unknown, of: readonly T[]): T => (of.includes(v as T) ? v as T : bad('word'));
const levels = (v: unknown): Level[] => list(v).map(object).map((l) => ({ cents: cents(l.cents), amount: whole(l.amount) }));

export function readRules(v: unknown): ExchangeRules {
  const r = object(v);
  return {
    chainId: int(r.chainId), exchange: address(r.exchange), usdc: address(r.usdc), minBuy: whole(r.minBuy), maxBuysADay: whole(r.maxBuysADay),
    orderLimit: whole(r.orderLimit), maxOpenOrders: int(r.maxOpenOrders), launchFeeBps: int(r.launchFeeBps), now: int(r.now),
  };
}

/** The text whose hash is in the market id. The same as `Terms::text` in mainnet/core/src/terms.rs. */
export const termsText = (t: MarketTerms): string =>
  `Probex market terms, version 1\nCategory: ${t.category}\nQuestion: ${t.question}\nRule: ${t.rule}\nIf unclear: ${t.ifUnclear}\nSource: ${t.sourceName}\nSource address: ${t.sourceUrl}`;

/** The id of a market: the hash of its terms, times and numbers, as the contract works it out. */
export const marketId = (m: Pick<ExchangeMarket, 'termsHash' | 'tradingEnds' | 'closeTime' | 'cancelTime' | 'disputeWindow' | 'bond' | 'feeBps'>): Hex => hashStruct({
  primaryType: 'Market', types: MARKET_TYPES,
  data: {
    termsHash: m.termsHash, tradingEnds: BigInt(m.tradingEnds), closeTime: BigInt(m.closeTime), cancelTime: BigInt(m.cancelTime),
    disputeWindow: BigInt(m.disputeWindow), bond: m.bond, feeBps: m.feeBps,
  },
});

/**
 * One market. The words, the times and the id must belong together: this site works the hashes out again, so what a visitor
 * reads is exactly what an order for this market is signed for.
 */
export function readMarket(v: unknown): ExchangeMarket {
  const m = object(v);
  const book = object(m.book);
  const last = m.lastMatch === null ? null : object(m.lastMatch);
  const market: ExchangeMarket = {
    id: hash(m.id), termsHash: hash(m.termsHash), termsText: text(m.termsText), category: text(m.category), question: text(m.question), rule: text(m.rule),
    ifUnclear: text(m.ifUnclear), sourceName: text(m.sourceName), sourceUrl: text(m.sourceUrl),
    tradingEnds: int(m.tradingEnds), closeTime: int(m.closeTime), cancelTime: int(m.cancelTime), disputeWindow: int(m.disputeWindow), bond: whole(m.bond), feeBps: int(m.feeBps),
    status: one(m.status, ['new', 'open', 'settling', 'final']), outcome: m.outcome === null ? null : one(m.outcome, ['yes', 'no', 'cancelled']),
    paused: flag(m.paused), trading: flag(m.trading), locked: whole(m.locked), book: { bids: levels(book.bids), asks: levels(book.asks) },
    lastMatch: last && { yesCents: cents(last.yesCents), at: int(last.at) }, volume: m.volume === null ? null : whole(m.volume), now: int(m.now),
  };
  const id = marketId(market);
  if (market.termsText !== termsText(market) || keccak256(stringToHex(market.termsText)) !== market.termsHash || id !== market.id) bad('the words do not belong to this market');
  if (!/^https:\/\//.test(market.sourceUrl)) bad('source');
  return market;
}

export function readOrder(v: unknown): OrderView {
  const o = object(v);
  return {
    hash: hash(o.hash), market: hash(o.market), wallet: address(o.wallet), buy: flag(o.buy), yes: flag(o.yes), priceCents: cents(o.priceCents),
    amount: whole(o.amount), filled: whole(o.filled), state: one(o.state, ['waiting', 'matched', 'sent', 'done', 'closed']),
    reason: o.reason === null ? null : text(o.reason), placedAt: int(o.placedAt), expiry: int(o.expiry),
    maxFeeBps: int(o.maxFeeBps), epoch: whole(o.epoch), salt: whole(o.salt),
    fills: list(o.fills).map(object).map((f) => ({
      amount: whole(f.amount), cents: cents(f.cents), usdc: whole(f.usdc), fee: whole(f.fee), at: int(f.at), tx: f.tx === null ? null : hash(f.tx),
    })),
  };
}

export function readWallet(v: unknown): WalletView {
  const w = object(v);
  return {
    wallet: address(w.wallet), epoch: whole(w.epoch), usdc: whole(w.usdc), approved: whole(w.approved), needed: whole(w.needed), boughtToday: whole(w.boughtToday),
    openOrders: int(w.openOrders), yes: whole(w.yes), no: whole(w.no), yesOffered: whole(w.yesOffered), noOffered: whole(w.noOffered),
    orders: list(w.orders).map(readOrder),
  };
}

/** What the server says about itself, for the owner's console. `historyAge`: seconds since it read every event, null when it never did. */
export type ExchangeHealth = {
  chainId: number; exchange: Address; operator: Address; historyAge: number | null;
  /** Whether it takes markets by the owner's signed request. */
  marketRequests: boolean;
  /** How many wallets may trade during a private trial. Null: every wallet. Undefined: the server does not say. */
  tradingWallets?: number | null;
};
export function readHealth(v: unknown): ExchangeHealth {
  const h = object(v);
  return { chainId: int(h.chainId), exchange: address(h.exchange), operator: address(h.operator), historyAge: h.historyAge === null ? null : int(h.historyAge), marketRequests: h.marketRequests === true,
    tradingWallets: h.tradingWallets === undefined || h.tradingWallets === null ? h.tradingWallets : int(h.tradingWallets) };
}
export const readTraders = (v: unknown): Address[] => list(object(v).wallets).map(address);

export const readMarkets = (v: unknown): ExchangeMarket[] => list(object(v).markets).map(readMarket);

const readSide = (v: unknown): SideSums => {
  const s = object(v);
  return { bought: whole(s.bought), paid: whole(s.paid), sold: whole(s.sold), got: whole(s.got), fees: whole(s.fees) };
};
const readHolding = (v: unknown): Holding => {
  const h = object(v);
  const past = h.history === null ? null : object(h.history);
  return {
    market: readMarket(h.market), yes: whole(h.yes), no: whole(h.no),
    history: past && {
      yes: readSide(past.yes), no: readSide(past.no), merged: whole(past.merged), paidOut: whole(past.paidOut), older: int(past.older),
      lines: list(past.lines).map(object).map((l) => ({
        kind: one(l.kind, ['buy', 'sell', 'merge', 'payout']), yes: whole(l.yes), no: whole(l.no), cents: l.cents === null ? null : cents(l.cents),
        usdc: whole(l.usdc), fee: whole(l.fee), held: flag(l.held), at: int(l.at), tx: hash(l.tx),
      })),
    },
  };
};

export function readPortfolio(v: unknown): ExchangePortfolio {
  const p = object(v);
  return {
    wallet: address(p.wallet), usdc: whole(p.usdc), needed: whole(p.needed), held: whole(p.held), complete: flag(p.complete),
    orders: list(p.orders).map(readOrder), markets: list(p.markets).map(readHolding), otherMarkets: list(p.otherMarkets).map(hash), now: int(p.now),
  };
}

const moment = (v: unknown): Moment => { const m = object(v); return { at: int(m.at), tx: hash(m.tx) }; };
const resultOf = (v: unknown) => ({ ...moment(v), outcome: one(object(v).outcome, ['yes', 'no', 'cancelled']) });
const maybe = <T>(v: unknown, read: (v: unknown) => T): T | null => (v === null ? null : read(v));

export function readAnalytics(v: unknown): ExchangeNumbers {
  const a = object(v);
  return {
    markets: list(a.markets).map(readMarket), now: int(a.now),
    trading: maybe(a.trading, (raw) => {
      const t = object(raw);
      return {
        volume: whole(t.volume), matches: int(t.matches), wallets: int(t.wallets), fees: whole(t.fees), otherMarkets: int(t.otherMarkets),
        days: list(t.days).map(object).map((d) => ({ day: int(d.day), volume: whole(d.volume), matches: int(d.matches) })),
        markets: list(t.markets).map(object).map((m) => ({ id: hash(m.id), volume: whole(m.volume), matches: int(m.matches), wallets: int(m.wallets) })),
      };
    }),
    money: maybe(a.money, (raw) => {
      const m = object(raw);
      return { held: whole(m.held), owed: whole(m.owed), locked: whole(m.locked), bonds: whole(m.bonds), kept: whole(m.kept), fees: whole(m.fees) };
    }),
    settlements: maybe(a.settlements, (raw) => list(raw).map(object).map((s) => ({
      market: hash(s.market), proposed: maybe(s.proposed, resultOf), disputed: maybe(s.disputed, moment), result: maybe(s.result, resultOf),
    }))),
  };
}
