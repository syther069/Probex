/**
 * Listings: V3 markets that are shown on the site before they exist on Arc. Pure. A listing holds the full terms of its
 * market. Its market id follows from its own id, so the listing page has the address the market will have, and the factory
 * can never create two markets for one listing.
 *
 * The market is built by the same code that builds a mainnet market from an approved draft. toIntent() gives it the shape
 * that code reads. Nothing is read from or written to the drafts themselves.
 */
import type { Hash } from 'viem';
import { coinGeckoPage } from '@/lib/coingecko';
import { launchProblems, V3_TARGET } from '@/lib/mainnet-launch';
import { commitmentHash } from '@/lib/market-terms';
import { getNetwork } from '@/lib/networks';
import { canonicalPriceWording } from '@/lib/x-intents-price-terms';
import { buildIntentMarket, CALENDAR_ORIGIN, creationParamsV3, INTENT_CATEGORY_IDS, type IntentMarket } from '@/lib/x-intents-publish';
import { validateWording } from '@/lib/x-intents-rules';
import type { IntentCategory, XIntent } from '@/lib/x-intents-types';
import { V2_MIN_OUTCOME_MS } from '@/lib/x-intents-window';

/** What the owner types or pastes. `closeTime` is an ISO time in UTC. */
export type ListingInput =
  | { kind: 'price'; symbol: string; threshold: number; closeTime: string }
  | {
    kind: 'event'; category: IntentCategory; question: string; rule: string; ifUnclear: string; sourceName: string; sourceUrl: string; closeTime: string;
    /** The owner opened the source: it is official, and it publishes exactly this result at the close time. */
    sourceChecked: boolean;
  };

export type ListingStatus = 'listed' | 'opened' | 'withdrawn';
/** What goes to Arc, except the seed: numbers as text, so it is the same after a trip through the database. */
export type ListingParams = Record<string, string | number | boolean>;
export type ListingTerms = {
  id: string; marketId: Hash; kind: 'price' | 'event'; category: IntentCategory; question: string; rule: string; ifUnclear: string;
  sourceName: string; sourceUrl: string; symbol: string | null; threshold: number | null;
  /** Unix seconds. */
  closeTime: number;
  sourceChecked: boolean; params: ListingParams; fingerprint: Hash;
};
export type Listing = ListingTerms & { status: ListingStatus; createdAt: string; openedAt: string | null };

const PRICE_UNCLEAR = 'The market is cancelled and every token pays 0.50 USDC.';
/** The shortest time between opening and close: the same 24 hours the creation checks. */
export const DAY_SECONDS = V2_MIN_OUTCOME_MS / 1000;

/** The fields of a listing from a form or a pasted file, or null. Anything else in it is dropped. */
export function listingInput(value: unknown): ListingInput | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const text = (key: string) => (typeof v[key] === 'string' ? (v[key] as string).trim() : null);
  const closeTime = text('closeTime');
  if (closeTime === null) return null;
  if (v.kind === 'price') {
    const symbol = text('symbol')?.toUpperCase();
    return symbol ? { kind: 'price', symbol, threshold: Number(v.threshold), closeTime } : null;
  }
  if (v.kind !== 'event') return null;
  const fields = { question: text('question'), rule: text('rule'), ifUnclear: text('ifUnclear'), sourceName: text('sourceName'), sourceUrl: text('sourceUrl') };
  if (Object.values(fields).some((f) => f === null) || typeof v.category !== 'string' || !Object.hasOwn(INTENT_CATEGORY_IDS, v.category)) return null;
  return { kind: 'event', category: v.category as IntentCategory, ...fields as Record<keyof typeof fields, string>, closeTime, sourceChecked: v.sourceChecked === true };
}

type Terms = Omit<ListingTerms, 'marketId' | 'params' | 'fingerprint'>;

/**
 * A listing in the shape the V3 creation reads. It is marked as a pick of Probex, so the market never claims to come from X.
 * What nobody measured stays empty; `venue` is left out because null would say that no other venue has this market.
 */
export function toIntent(l: Terms): XIntent {
  const closes = new Date(l.closeTime * 1000).toISOString();
  return {
    id: l.id, chainId: getNetwork('mainnet').chainId, status: 'approved', group: 'markets', kind: l.kind, category: l.category, ladderId: null, ladderStep: null,
    topic: l.question, question: l.question, rule: l.rule, ifUnclear: l.ifUnclear, deadline: closes.slice(0, 10), deadlineTime: closes,
    sourceName: l.sourceName, sourceUrl: l.sourceUrl, symbol: l.symbol, threshold: l.threshold, watchWord: null,
    heat: 0, heatFlags: [], peakHeat: 0, xLean: null, xLeanState: 'unknown', approxPosts: 0, venue: undefined as unknown as null, counterCase: null,
    citations: [], counterCitations: [], evidence: null, activityState: null, lastObservedAt: null, lastVerifiedAt: null, lastVerifyFailedAt: null, heatHistory: [],
    model: CALENDAR_ORIGIN, createdAt: closes, decidedAt: null, publishedMarketId: null, error: null,
  };
}

/** Everything createMarkets is sent for this market, without the seed. */
export function listingParams(market: IntentMarket): ListingParams {
  const { initialLiquidity: _seed, ...params } = creationParamsV3(market);
  return Object.fromEntries(Object.entries(params).map(([key, v]) => [key, typeof v === 'bigint' ? v.toString() : v]));
}

/** Why the launch rules refuse these terms. The owner's look at the source stands in for the paid source check of a draft. */
export const listingProblems = (l: Terms): string[] => launchProblems(toIntent(l), { ownerCheckedSource: l.sourceChecked });

/** The names of the fields that would go to Arc now but differ from what was published. A build that fails is one too. */
export function listingChanges(l: ListingTerms, now: Date): string[] {
  const built = buildIntentMarket(toIntent(l), now, { target: V3_TARGET, initialLiquidity: 0n, reconcile: true });
  if (!built.ok) return [built.error];
  const params = listingParams(built.market);
  const names = [...new Set([...Object.keys(params), ...Object.keys(l.params)])].filter((k) => params[k] !== l.params[k]);
  return names.length || commitmentHash(params) === l.fingerprint ? names : ['fingerprint'];
}

/** A market needs at least 24 hours between its opening and its close. */
export const openUntil = (l: Pick<Listing, 'closeTime'>): number => l.closeTime - DAY_SECONDS;
export const canOpen = (l: Pick<Listing, 'status' | 'closeTime'>, nowSeconds: number): boolean => l.status === 'listed' && nowSeconds <= openUntil(l);

/** The frozen terms of a new listing, or every reason it cannot be published. */
export function buildListing(id: string, input: ListingInput, now: Date): { ok: true; listing: ListingTerms } | { ok: false; reasons: string[] } {
  const refuse = (...reasons: string[]) => ({ ok: false as const, reasons: [...new Set(reasons)] });
  const ms = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(input.closeTime) ? Date.parse(input.closeTime) : Number.NaN;
  if (!Number.isFinite(ms)) return refuse('The close time is not a valid time');
  if (ms % 60_000) return refuse('The close time must be a whole minute');
  let terms: Terms;
  if (input.kind === 'price') {
    const wording = canonicalPriceWording({ symbol: input.symbol, threshold: input.threshold, deadlineTime: new Date(ms).toISOString() });
    if (!wording) return refuse('A price listing needs a known coin and a target price above 0');
    terms = {
      id, kind: 'price', category: 'CRYPTO', ...wording, ifUnclear: PRICE_UNCLEAR, sourceName: 'CoinGecko', sourceUrl: '', symbol: input.symbol,
      threshold: input.threshold, closeTime: ms / 1000, sourceChecked: false,
    };
    const problems = listingProblems(terms);
    if (problems.length) return refuse(...problems);
    terms.sourceUrl = coinGeckoPage(input.symbol);
  } else {
    const { kind, category, question, rule, ifUnclear, sourceName, sourceUrl, sourceChecked } = input;
    terms = { id, kind, category, question, rule, ifUnclear, sourceName, sourceUrl, symbol: null, threshold: null, closeTime: ms / 1000, sourceChecked };
  }
  const intent = toIntent(terms);
  const wording = validateWording(intent, { network: 'mainnet', env: {} });
  const built = buildIntentMarket(intent, now, { target: V3_TARGET, initialLiquidity: 0n });
  const reasons = [
    ...(terms.kind === 'event' && !terms.sourceChecked ? ['Open the source and confirm that it is official and publishes exactly this result at the close time'] : []),
    ...listingProblems(terms), ...(wording.ok ? [] : wording.reasons), ...(built.ok ? [] : [built.error]),
  ];
  if (reasons.length || !built.ok) return refuse(...reasons);
  const params = listingParams(built.market);
  return { ok: true, listing: { ...terms, marketId: built.market.marketId, params, fingerprint: commitmentHash(params) } };
}
