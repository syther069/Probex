/**
 * What the exchange server's owner paths say (mainnet/server/src/desk.rs and support.rs), checked before a page shows it. The
 * server works everything out; this only reads. Safe for the browser.
 */
import type { Address, Hex } from 'viem';
import type { Form } from './listing';
import { address, flag, hash, int, list, object, one, text, whole, cents } from './types';

// ------------------------------------------------------------------------------------------------- funding a market

export type PlannedOrder = { yes: boolean; priceCents: number; amount: bigint };
export type FundPlan = {
  orders: PlannedOrder[]; yesCents: number; noCents: number; /** On each side. */ tokens: bigint; cost: bigint;
  /** The most the exchange can take, with the highest fee. */ need: bigint;
  /** What still fits into the market by the limits of the contract. */ room: bigint; moreThanFits: boolean;
};
export function readPlan(v: unknown): FundPlan {
  const p = object(v);
  return {
    orders: list(p.orders).map(object).map((o) => ({ yes: flag(o.yes), priceCents: cents(o.priceCents), amount: whole(o.amount) })),
    yesCents: cents(p.yesCents), noCents: cents(p.noCents), tokens: whole(p.tokens), cost: whole(p.cost), need: whole(p.need), room: whole(p.room), moreThanFits: flag(p.moreThanFits),
  };
}

const REFUSED: Record<string, string> = {
  not_proposer: 'Only the wallet with the PROPOSER role can fund a market.',
  fund_too_small: 'This is too little. Each side needs at least 0.10 USDC, so start with about 0.50 USDC, and more when the price is far from 50.',
  too_many_orders: 'This needs more than 20 waiting orders, which is the most for one wallet. Choose a smaller amount, or take old orders back first.',
  bad_price: 'Choose a YES price further away from 0 and 100.', bad_gap: 'Choose another gap.', bad_amount: 'This amount cannot be used.',
  paused: 'This market is paused.', trading_ended: 'Trading in this market has ended.', unknown_market: 'The exchange server does not know this market.',
  order_limit: 'The limit for one order is too low right now.',
  no_link: 'This is no link of a market. Copy the address of a market page on testnet.', mainnet_link: 'This market is on mainnet already. Copy the link of a testnet market.',
  not_on_testnet: 'There is no such market on testnet.', testnet_unavailable: 'The testnet markets cannot be read right now. Try again in a moment.',
};
export const deskMessage = (code: unknown): string => (typeof code === 'string' && Object.hasOwn(REFUSED, code) ? REFUSED[code] : 'The exchange server did not answer as expected. Nothing changed. Try again in a moment.');

// ------------------------------------------------------------------------------------------------- a market of testnet

export type Copied = { form: Form; missing: string[]; ended: boolean; ready: boolean };
/** The form field of the console is "2027-01-15T08:00" and always UTC. */
const minute = (at: number): string => new Date(at * 1_000).toISOString().slice(0, 16);
export function readCopied(v: unknown): Copied {
  const c = object(v); const m = object(c.market);
  return {
    form: {
      category: text(m.category), question: text(m.question), rule: text(m.rule), ifUnclear: text(m.ifUnclear), sourceName: text(m.sourceName), sourceUrl: text(m.sourceUrl),
      tradingEnds: minute(int(m.tradingEnds)), closeTime: minute(int(m.closeTime)), cancelTime: minute(int(m.cancelTime)),
      disputeDays: String(int(m.disputeWindow) / 86_400), bond: String(whole(m.bond) / 1_000_000n),
    },
    missing: list(c.missing).map(text), ended: flag(c.ended), ready: flag(c.ready),
  };
}

/** The links in a pasted text, one market each. What is no link stays in the list, so the owner sees it. */
export const linksIn = (pasted: string): string[] => [...new Set(pasted.split(/[\s,]+/).map((l) => l.trim()).filter(Boolean))].slice(0, 20);

// ------------------------------------------------------------------------------------------------- who did what

export type WalletRow = { wallet: Address; firstAt: number; lastAt: number; orders: number; waiting: number; matches: number; bought: bigint; sold: bigint; fees: bigint; paidOut: bigint };
export type OrderRow = {
  hash: Hex; market: Hex; wallet: Address; buy: boolean; yes: boolean; priceCents: number; amount: bigint; filled: bigint; state: 'waiting' | 'done' | 'closed'; reason: string | null; placedAt: number; expiry: number;
};
export const LINE_KINDS = ['matched', 'merged', 'paid_out', 'held', 'sent', 'proposed', 'disputed', 'final', 'bond_lost', 'fees_sent'] as const;
export type Line = {
  kind: (typeof LINE_KINDS)[number]; at: number; tx: Hex; market: Hex | null; wallet: Address | null; other: Address | null; buys: boolean | null; yes: boolean | null; cents: number | null;
  tokens: bigint | null; usdc: bigint | null; fee: bigint | null; outcome: 'yes' | 'no' | 'cancelled' | null;
};
export type Activity = { wallets: WalletRow[]; orders: OrderRow[]; lines: Line[]; allOrders: boolean; allEvents: boolean; known: boolean; now: number };

const maybe = <T>(v: unknown, read: (v: unknown) => T): T | null => (v === null ? null : read(v));
/** One way of writing an address everywhere, so two lists can be put together. */
const low = (v: unknown): Address => address(v).toLowerCase() as Address;
export function readActivity(v: unknown): Activity {
  const a = object(v);
  return {
    wallets: list(a.wallets).map(object).map((w) => ({
      wallet: low(w.wallet), firstAt: int(w.firstAt), lastAt: int(w.lastAt), orders: int(w.orders), waiting: int(w.waiting), matches: int(w.matches), bought: whole(w.bought), sold: whole(w.sold), fees: whole(w.fees), paidOut: whole(w.paidOut),
    })),
    orders: list(a.orders).map(object).map((o) => ({
      hash: hash(o.hash), market: hash(o.market), wallet: low(o.wallet), buy: flag(o.buy), yes: flag(o.yes), priceCents: cents(o.priceCents), amount: whole(o.amount), filled: whole(o.filled),
      state: one(o.state, ['waiting', 'done', 'closed']), reason: maybe(o.reason, text), placedAt: int(o.placedAt), expiry: int(o.expiry),
    })),
    lines: list(a.lines).map(object).map((l) => ({
      kind: one(l.kind, LINE_KINDS), at: int(l.at), tx: hash(l.tx), market: maybe(l.market, hash), wallet: maybe(l.wallet, low), other: maybe(l.other, low), buys: maybe(l.buys, flag), yes: maybe(l.yes, flag),
      cents: maybe(l.cents, cents), tokens: maybe(l.tokens, whole), usdc: maybe(l.usdc, whole), fee: maybe(l.fee, whole), outcome: maybe(l.outcome, (o) => one(o, ['yes', 'no', 'cancelled'])),
    })),
    allOrders: flag(a.allOrders), allEvents: flag(a.allEvents), known: flag(a.known), now: int(a.now),
  };
}

// ------------------------------------------------------------------------------------------------- messages of visitors

export const MESSAGE_KINDS = [['problem', 'Something is broken'], ['market', 'A market or its result'], ['money', 'My trade or my money'], ['idea', 'An idea or feedback'], ['other', 'Something else']] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number][0];
export type SupportMessage = { id: number; at: number; kind: MessageKind; network: 'testnet' | 'mainnet'; message: string; contact: string; wallet: string; link: string; done: boolean };
export const readMessages = (v: unknown): SupportMessage[] => list(object(v).messages).map(object).map((m) => ({
  id: int(m.id), at: int(m.at), kind: one(m.kind, MESSAGE_KINDS.map(([kind]) => kind)), network: one(m.network, ['testnet', 'mainnet']), message: text(m.message), contact: text(m.contact), wallet: text(m.wallet), link: text(m.link), done: flag(m.done),
}));
