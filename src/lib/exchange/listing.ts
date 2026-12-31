/**
 * Putting a market on the list of the exchange server, and taking one off, by a request the owner signs with the wallet that
 * proposes results (mainnet/server/src/listing.rs). The signature costs nothing and nothing goes to Arc. Safe for the browser.
 */
import { keccak256, stringToHex, type Hex } from 'viem';
import { PlainError, parseUsdc } from '@/lib/v2-trade-ui';
import { checkSigner } from './console';
import { checkRules, ExchangeError, fetchMarket, rejected, siteExchange, type Clients } from './orders';
import { marketId, orderDomain, readMarket, termsText, type ExchangeMarket, type ExchangeRules, type MarketTerms } from './types';

const DAY = 86_400;
export const CATEGORIES = ['crypto', 'economics', 'politics', 'sports', 'technology', 'culture'] as const;
const BOND = { least: 25_000_000n, most: 500_000_000n };
/** How long a signature counts, in Arc's time. The server takes at most an hour. */
const VALID = 600;

export const LIST_TYPES = {
  AddMarket: [
    { name: 'category', type: 'string' }, { name: 'question', type: 'string' }, { name: 'rule', type: 'string' }, { name: 'ifUnclear', type: 'string' }, { name: 'sourceName', type: 'string' }, { name: 'sourceUrl', type: 'string' },
    { name: 'tradingEnds', type: 'uint64' }, { name: 'closeTime', type: 'uint64' }, { name: 'cancelTime', type: 'uint64' }, { name: 'disputeWindow', type: 'uint64' }, { name: 'bond', type: 'uint128' }, { name: 'feeBps', type: 'uint16' },
    { name: 'validUntil', type: 'uint64' },
  ],
  HideMarket: [{ name: 'marketId', type: 'bytes32' }, { name: 'validUntil', type: 'uint64' }],
} as const;

export type Draft = MarketTerms & { tradingEnds: number; closeTime: number; cancelTime: number; disputeWindow: number; bond: bigint };

// ------------------------------------------------------------------------------------------------- the form

/** The form as typed. The three times are "2027-01-15T08:00" and always mean UTC. */
export type Form = Record<keyof MarketTerms | 'tradingEnds' | 'closeTime' | 'cancelTime' | 'disputeDays' | 'bond', string>;
/** A pasted text often has line breaks, and the terms have none. */
const oneLine = (text: string): string => text.replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ').trim();
const utc = (text: string): number => (/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(text) ? Date.parse(`${text}:00Z`) / 1_000 : NaN);
/** A day to propose, the time to dispute, and two days for a ruling. */
export const earliestCancel = (closeTime: number, disputeWindow: number): number => closeTime + 3 * DAY + disputeWindow;

/** The market the form describes, or null while a time or number is missing. Its words are still to be checked. */
export function draftFrom(form: Form): Draft | null {
  const closeTime = utc(form.closeTime);
  const disputeWindow = Number(form.disputeDays) * DAY;
  const tradingEnds = form.tradingEnds ? utc(form.tradingEnds) : closeTime;
  const cancelTime = form.cancelTime ? utc(form.cancelTime) : earliestCancel(closeTime, disputeWindow);
  const bond = parseUsdc(form.bond.trim());
  if (bond === null || ![closeTime, disputeWindow, tradingEnds, cancelTime].every(Number.isSafeInteger)) return null;
  const { category, question, rule, ifUnclear, sourceName, sourceUrl } = form;
  return { category, question: oneLine(question), rule: oneLine(rule), ifUnclear: oneLine(ifUnclear), sourceName: oneLine(sourceName), sourceUrl: oneLine(sourceUrl), tradingEnds, closeTime, cancelTime, disputeWindow, bond };
}

export type Problem = { field: keyof Draft; text: string };
const TEXTS = [['question', 'The question', 300], ['rule', 'The rule', 2_000], ['ifUnclear', 'The text for an unclear result', 1_000], ['sourceName', 'The name of the source', 100], ['sourceUrl', 'The address of the source', 500]] as const;

/** Why the server would refuse this market. The same limits as `Terms::problem` and `Entry::build` there. */
export function draftProblems(d: Draft, now: number): Problem[] {
  const out: Problem[] = [];
  const no = (field: keyof Draft, text: string) => { if (!out.some((p) => p.field === field)) out.push({ field, text }); };
  if (!(CATEGORIES as readonly string[]).includes(d.category)) no('category', 'Choose a category.');
  for (const [field, name, most] of TEXTS) {
    const text = d[field]; const length = [...text].length;
    if (length === 0) no(field, `${name} is missing.`);
    else if (length > most) no(field, `${name} has ${length} characters. At most ${most} are possible.`);
    else if (text.trim() !== text || /[\p{Cc}\u2028\u2029]/u.test(text)) no(field, `${name} must be one line without a space at its ends.`);
  }
  if (!d.sourceUrl.startsWith('https://') || /\s/.test(d.sourceUrl)) no('sourceUrl', 'The address of the source must start with https:// and have no space.');
  if (d.tradingEnds <= now) no('tradingEnds', 'Trading must end later than now.');
  else if (d.tradingEnds > d.closeTime) no('tradingEnds', 'Trading cannot end after the close.');
  if (d.closeTime > now + 366 * DAY) no('closeTime', 'The close can be at most 366 days away.');
  if (d.disputeWindow < DAY || d.disputeWindow > 7 * DAY) no('disputeWindow', 'The time to dispute must be 1 to 7 days.');
  else if (d.cancelTime < earliestCancel(d.closeTime, d.disputeWindow)) no('cancelTime', `The cancel time must be at least ${3 + d.disputeWindow / DAY} days after the close: a day to propose, the time to dispute and 2 days for a ruling.`);
  if (d.cancelTime > d.closeTime + 30 * DAY) no('cancelTime', 'The cancel time can be at most 30 days after the close.');
  if (d.bond < BOND.least || d.bond > BOND.most) no('bond', 'The bond must be 25 to 500 USDC.');
  return out;
}

/** The exact text that is hashed, and the id that comes out. One other letter or second makes another market. */
export function marketOf(d: Draft, feeBps: number): { id: Hex; termsText: string; termsHash: Hex } {
  const text = termsText(d); const termsHash = keccak256(stringToHex(text));
  return { id: marketId({ ...d, termsHash, feeBps }), termsText: text, termsHash };
}

// ------------------------------------------------------------------------------------------------- the requests

/** Hands a signed request on, through the site's server behind the console's sign-in. */
export type Post = (step: 'add' | 'hide', body: unknown) => Promise<{ status: number; json: unknown }>;
/** `unknown`: no clear answer. Then it is never called failed. */
export type Listed = { state: 'done' | 'unknown'; text: string; id: Hex; market: ExchangeMarket | null };

const NOTHING = 'Nothing changed.';
const REFUSED: Record<string, string> = {
  switched_off: 'The exchange server has these requests switched off (EXCHANGE_MARKET_REQUESTS).', not_proposer: 'The exchange server says that this wallet does not have the PROPOSER role.',
  bad_signature: 'The signature does not fit. Check that the right wallet is connected.', signature_expired: 'The signature was too old. Sign again.', valid_too_long: 'The signature would count for too long. Sign again.',
  bad_words: 'The exchange server does not take one of the texts.', bad_times: 'The exchange server does not take the times.', bad_dispute_window: 'The time to dispute must be 1 to 7 days.', bad_bond: 'The bond must be 25 to 500 USDC.',
  bad_cancel_time: 'The exchange server does not take the cancel time.', bad_fee: 'The fee of new markets has changed. Reload the page.', trading_ended: 'Trading would already have ended.',
  market_hidden: 'This very market was hidden before, and that is for good. Add one with other words or times.', has_matches: 'People have tokens in this market, so it cannot be hidden. You can pause it under Controls.',
  too_many_requests: 'Too many requests. Wait a minute and try again.',
};
const known = (table: Record<string, string>, code: string) => (Object.hasOwn(table, code) ? table[code] : null);

/** The checks before the signature, and until when it counts: by Arc's clock, not this computer's. */
async function ready(clients: Clients, rules: ExchangeRules): Promise<{ now: number; validUntil: number }> {
  checkRules(rules, clients);
  await checkSigner(clients, 'PROPOSER');
  const { timestamp } = await clients.publicClient.getBlock({ blockTag: 'latest' }).catch(() => { throw new PlainError('Arc does not answer right now. Nothing was signed. Try again in a moment.'); });
  return { now: Number(timestamp), validUntil: Number(timestamp) + VALID };
}

type Typed = { primaryType: 'AddMarket' | 'HideMarket'; message: Record<string, unknown> };
async function signed(clients: Clients, typed: Typed): Promise<Hex> {
  try {
    return await clients.walletClient.signTypedData({ account: clients.account, domain: orderDomain({ chainId: clients.chain.id, exchange: siteExchange(clients) }), types: LIST_TYPES, ...typed } as Parameters<Clients['walletClient']['signTypedData']>[0]);
  } catch (error) {
    throw rejected(error) ? new PlainError('You did not sign, so nothing changed.') : error;
  }
}

/** The answer, or null when nobody knows what happened. Throws the sentence to show when the server refused. */
async function answer(post: Post, step: 'add' | 'hide', body: unknown): Promise<Record<string, unknown> | null> {
  const got = await post(step, body).catch(() => null);
  if (!got) return null;
  if (got.status === 200 || got.status === 201) return (got.json ?? {}) as Record<string, unknown>;
  const code = (got.json as { error?: unknown } | null)?.error;
  if (typeof code !== 'string') {
    if (got.status === 404) throw new PlainError(`You are signed out. Sign in again. ${NOTHING}`);
    return null;
  }
  // The server says "busy" before it does anything.
  if (step === 'hide' && code === 'busy') throw new PlainError(`A match is on its way, or the server is sending something. ${NOTHING} Try again in a moment.`);
  const why = known(REFUSED, code);
  if (!why && got.status >= 500) return null;
  throw new PlainError(`${why ?? 'The exchange server did not accept this.'} ${NOTHING}`);
}

/** Signs a new market and puts it on the list. The words were shown before; `rules` are the ones the shown id was worked out with. */
export async function addMarket(clients: Clients, { draft, rules, post }: { draft: Draft; rules: ExchangeRules; post: Post }): Promise<Listed> {
  const { now, validUntil } = await ready(clients, rules);
  const problem = draftProblems(draft, now)[0];
  if (problem) throw new PlainError(`${problem.text} Nothing was signed.`);
  const { category, question, rule, ifUnclear, sourceName, sourceUrl, tradingEnds, closeTime, cancelTime, disputeWindow, bond } = draft;
  const words = { category, question, rule, ifUnclear, sourceName, sourceUrl }; const feeBps = rules.launchFeeBps;
  const { id } = marketOf(draft, feeBps);
  const signature = await signed(clients, {
    primaryType: 'AddMarket',
    message: { ...words, tradingEnds: BigInt(tradingEnds), closeTime: BigInt(closeTime), cancelTime: BigInt(cancelTime), disputeWindow: BigInt(disputeWindow), bond, feeBps, validUntil: BigInt(validUntil) },
  });
  const got = await answer(post, 'add', { market: { ...words, tradingEnds, closeTime, cancelTime, disputeWindow, bond: bond.toString(), feeBps }, wallet: clients.account, validUntil, signature });
  const done = (market: ExchangeMarket | null): Listed => ({ state: 'done', id, market, text: 'The market is on the list. Its words, times and numbers can never change.' });
  if (got?.id === id) {
    try { return done(readMarket(got.market)); } catch { return done(null); }
  }
  const market = await fetchMarket(id).catch(() => null);
  if (market?.id === id) return done(market);
  return { state: 'unknown', id, market: null, text: 'The exchange server gave no clear answer, so it is not known whether the market is on the list. Signing the same market again is harmless: it is never listed twice.' };
}

/** Takes a market off the list, for good. The server refuses when anybody has tokens in it. */
export async function hideMarket(clients: Clients, { id, rules, post }: { id: Hex; rules: ExchangeRules; post: Post }): Promise<Listed> {
  const { validUntil } = await ready(clients, rules);
  const signature = await signed(clients, { primaryType: 'HideMarket', message: { marketId: id, validUntil: BigInt(validUntil) } });
  const got = await answer(post, 'hide', { id, wallet: clients.account, validUntil, signature });
  const done = (text: string): Listed => ({ state: 'done', id, market: null, text });
  if (got?.result === 'hidden') return done('The market is off the list, for good.');
  if (got?.result === 'not_listed') return done('This market was not on the list any more.');
  const gone = await fetchMarket(id).then(() => false, (error) => error instanceof ExchangeError && error.code === 'not_found');
  if (gone) return done('The market is off the list, for good.');
  return { state: 'unknown', id, market: null, text: 'The exchange server gave no clear answer, so it is not known whether the market is hidden. Asking again is harmless.' };
}
