/**
 * X Intents venue check (spec idea 5). For a draft, search Kalshi and Polymarket for a similar market: keyword
 * overlap on the question plus a close date within ±7 days of the draft's deadline. A match is shown as a reference
 * (link and YES price); no match earns the "First on Probex" badge. Venue prices are display only and never settle
 * anything.
 *
 * Kalshi: the documented `/trade-api/v2/events` API has no keyword search, so this uses Kalshi's public search
 * endpoint (`/v1/search/series`, the one kalshi.com uses), which returns events with nested markets and prices.
 * Polymarket: Gamma `/public-search`. Both are public GETs. `fetch` is injectable; the parsers are pure.
 */
import type { RawIntentCandidate, VenueMatch } from '@/lib/x-intents-types';

export const KALSHI_SEARCH_URL = 'https://api.elections.kalshi.com/v1/search/series';
export const POLYMARKET_SEARCH_URL = 'https://gamma-api.polymarket.com/public-search';
export const DEADLINE_WINDOW_DAYS = 7;
export const MIN_OVERLAP = 0.5;
export const MIN_SHARED_WORDS = 2;
const KALSHI_MAX_SPREAD = 0.2;
const TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 400;

export type VenueFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** One venue market, normalised. `closesAt` is ISO; `yesPrice` is 0..1 or null. */
export type VenueMarket = VenueMatch & { closesAt: string | null };

// ---------------------------------------------------------------------------------------------------------------
// Words

const STOPWORDS = new Set([
  'will', 'the', 'a', 'an', 'be', 'been', 'of', 'in', 'on', 'by', 'to', 'at', 'for', 'before', 'after', 'and', 'or',
  'is', 'are', 'does', 'do', 'who', 'what', 'which', 'this', 'that', 'it', 'its', 'as', 'than', 'with', 'from', 'into',
  'their', 'there', 'any', 'its', 'has', 'have', 'his', 'her', 'end', 'next', 'this', 'year', 'until', 'between',
]);
/** Words every drafted question uses; they say nothing about the topic, so they never count as a match or a query. */
const GENERIC = new Set([
  'official', 'officially', 'publicly', 'public', 'announce', 'announces', 'announced', 'state', 'states', 'stated',
  'site', 'website', 'page', 'list', 'listed', 'show', 'shows', 'report', 'reports', 'reported', 'confirm', 'confirms',
  'confirmed', 'per', 'price', 'trade', 'level', 'utc', 'et', 'percent', 'least', 'most',
]);
const MONTHS: Record<string, string> = {
  jan: 'january', feb: 'february', mar: 'march', apr: 'april', jun: 'june', jul: 'july', aug: 'august',
  sep: 'september', sept: 'september', oct: 'october', nov: 'november', dec: 'december',
};
const MONTH_NAMES = new Set(Object.values(MONTHS).concat('may'));
const SYNONYMS: Record<string, string> = {
  hike: 'raise', hikes: 'raise', raises: 'raise', raised: 'raise', increase: 'raise', increases: 'raise',
  cuts: 'cut', lower: 'cut', lowers: 'cut', reduce: 'cut', reduces: 'cut',
  fomc: 'fed', bp: 'bps', btc: 'bitcoin', eth: 'ethereum', rates: 'rate',
};

/** A threshold token; a leading ¬ marks a negative number ("-0.2" and "0.2" are different thresholds). */
const NEG = '¬';
const isNumber = (token: string) => /^¬?\d+(\.\d+)?$/.test(token);
const isYear = (token: string) => isNumber(token) && Number(token) >= 1900 && Number(token) <= 2100 && !token.includes('.');

/** Lowercase topic words with filler dropped, synonyms folded, "$50k" → 50000, "25bps" → 25 bps, day-of-month dropped. */
export function venueTokens(text: string): string[] {
  let t = ` ${text.toLowerCase().replace(/[−–]/g, '-')} `;
  // A minus directly before a number, after a space or opening bracket, is a sign (not a range dash or hyphen).
  t = t.replace(/([\s(])-(\$?\d)/g, `$1${NEG}$2`);
  while (/(\d),(\d{3})/.test(t)) t = t.replace(/(\d),(\d{3})/g, '$1$2');
  t = t.replace(/\$?(\d+(?:\.\d+)?)\s*(k|m|bn|b)\b/g, (_, n: string, unit: string) =>
    String(Math.round(Number(n) * (unit === 'k' ? 1e3 : unit === 'm' ? 1e6 : 1e9))));
  // Clock times and form names are not thresholds: "00:00 UTC" goes, "Form 10-Q" becomes one word.
  t = t.replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, ' ').replace(/\b(\d+)-([a-z])\b/g, '$1$2');
  t = t.replace(/basis points?/g, 'bps').replace(/federal reserve/g, 'fed').replace(/\bu\.s\.?\b|united states/g, 'us')
    .replace(/\bshut[\s-]?down\b/g, 'shutdown').replace(/(\d)(bps|bp|%)/g, '$1 $2').replace(/(\d)(st|nd|rd|th)\b/g, '$1');
  const raw = t.replace(/[^a-z0-9.¬]+/g, ' ').split(' ').map((w) => w.replace(/^\.+|\.+$/g, '')).filter(Boolean);
  const out: string[] = [];
  raw.forEach((word, i) => {
    const w = SYNONYMS[MONTHS[word] ?? word] ?? MONTHS[word] ?? word;
    if (STOPWORDS.has(w) || GENERIC.has(w)) return;
    // "December 9": the day is a date, not a threshold; the deadline window handles dates.
    if (isNumber(w) && Number(w) <= 31 && i > 0 && MONTH_NAMES.has(MONTHS[raw[i - 1]] ?? raw[i - 1])) return;
    out.push(w);
  });
  return [...new Set(out)];
}

/**
 * Overlap of topic words (shared / smaller set), 0..1. Month names and years do not count: the deadline window
 * handles dates. Thresholds must agree: when both sides name a number that is not a year, they must share one
 * ("$50,000" never matches "$45,000"; "25 bps" never matches "0 bps").
 */
export function matchScore(question: string, venueTitle: string): number {
  const a = venueTokens(question);
  const b = venueTokens(venueTitle);
  const numsA = a.filter((w) => isNumber(w) && !isYear(w));
  const numsB = b.filter((w) => isNumber(w) && !isYear(w));
  if (numsA.length && numsB.length && !numsA.some((n) => numsB.includes(n))) return 0;
  const topical = (w: string) => !isNumber(w) && !MONTH_NAMES.has(w);
  const wordsA = a.filter(topical);
  const wordsB = new Set(b.filter(topical));
  const shared = wordsA.filter((w) => wordsB.has(w)).length;
  if (shared < MIN_SHARED_WORDS) return 0;
  return shared / Math.min(wordsA.length, wordsB.size);
}

/** A short search phrase (at most 4 topic words, original spelling) from a question or topic. */
export function venueQuery(text: string): string {
  const words = text.toLowerCase().replace(/[^a-z0-9\s-]+/g, ' ').split(/\s+/)
    .filter((w) => w && !isNumber(w) && w.length > 1 && !STOPWORDS.has(w) && !GENERIC.has(w) && !MONTH_NAMES.has(MONTHS[w] ?? w));
  return [...new Set(words)].slice(0, 4).join(' ');
}

/** The searches for one candidate: its question, then its topic (deduped, empty ones dropped). */
export function venueQueries(candidate: Pick<RawIntentCandidate, 'question' | 'topic'>): string[] {
  return [...new Set([venueQuery(candidate.question), venueQuery(candidate.topic)].filter(Boolean))];
}

// ---------------------------------------------------------------------------------------------------------------
// Parsers (pure)

const num = (value: unknown): number | undefined => {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
};
const round = (value: number) => Math.round(value * 1000) / 1000;

/** Kalshi YES price: mid of a tight book, else last trade. `*_dollars` strings ("0.9600") first, cents as fallback. */
export function kalshiYesPrice(market: Record<string, unknown>): number | null {
  const dollars = (field: string) => num(market[`${field}_dollars`]) ?? (num(market[field]) !== undefined ? num(market[field])! / 100 : undefined);
  const bid = dollars('yes_bid');
  const ask = dollars('yes_ask');
  if (bid !== undefined && ask !== undefined && bid > 0 && ask < 1 && ask >= bid && ask - bid <= KALSHI_MAX_SPREAD) return round((bid + ask) / 2);
  const last = dollars('last_price');
  return last !== undefined && last > 0 && last < 1 ? round(last) : null;
}

/** Kalshi `/v1/search/series`: one VenueMarket per open child market. */
export function parseKalshiSearch(payload: unknown): VenueMarket[] {
  const page = (payload as { current_page?: unknown })?.current_page;
  const out: VenueMarket[] = [];
  for (const event of Array.isArray(page) ? page as Record<string, unknown>[] : []) {
    if (!event || typeof event !== 'object') continue;
    const series = typeof event.series_ticker === 'string' ? event.series_ticker : null;
    const eventTicker = typeof event.event_ticker === 'string' ? event.event_ticker : null;
    if (!series && !eventTicker) continue;
    for (const market of Array.isArray(event.markets) ? event.markets as Record<string, unknown>[] : []) {
      if (!market || typeof market !== 'object') continue;
      if (typeof market.result === 'string' && market.result) continue; // settled
      const title = typeof market.title === 'string' && market.title
        ? market.title
        : [event.event_title, market.yes_subtitle].filter((s) => typeof s === 'string' && s).join(': ');
      if (!title) continue;
      const closesAt = [market.close_ts, market.expected_expiration_ts].find((s) => typeof s === 'string' && !Number.isNaN(Date.parse(s))) as string | undefined;
      out.push({
        venue: 'kalshi',
        url: `https://kalshi.com/markets/${(series ?? eventTicker!).toLowerCase()}`,
        title,
        yesPrice: kalshiYesPrice(market),
        closesAt: closesAt ?? null,
        // Not read: Kalshi's volume and liquidity field names (and units) were not confirmed against a live response.
        volume24hUsd: null,
        liquidityUsd: null,
      });
    }
  }
  return out;
}

/** A non-negative USD amount from a number or numeric string; null otherwise. */
const usdAmount = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};

const jsonList = (value: unknown): unknown[] => {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
};

/** Polymarket Gamma `/public-search`: one VenueMarket per open binary Yes/No market. */
export function parsePolymarketSearch(payload: unknown): VenueMarket[] {
  const events = (payload as { events?: unknown })?.events;
  const out: VenueMarket[] = [];
  for (const event of Array.isArray(events) ? events as Record<string, unknown>[] : []) {
    if (!event || typeof event !== 'object') continue;
    if (typeof event.slug !== 'string' || !event.slug || event.closed === true) continue;
    for (const market of Array.isArray(event.markets) ? event.markets as Record<string, unknown>[] : []) {
      if (!market || typeof market !== 'object') continue;
      if (market.closed === true || market.active === false || typeof market.question !== 'string') continue;
      const outcomes = jsonList(market.outcomes).map((o) => String(o).toLowerCase());
      const prices = jsonList(market.outcomePrices).map(num);
      const yes = outcomes.indexOf('yes');
      if (outcomes.length !== 2 || yes === -1 || !outcomes.includes('no')) continue;
      const price = prices[yes];
      const closesAt = [market.endDate, event.endDate].find((s) => typeof s === 'string' && !Number.isNaN(Date.parse(s))) as string | undefined;
      out.push({
        venue: 'polymarket',
        url: `https://polymarket.com/event/${event.slug}`,
        title: market.question,
        yesPrice: price !== undefined && price >= 0 && price <= 1 ? round(price) : null,
        closesAt: closesAt ?? null,
        volume24hUsd: usdAmount(market.volume24hr),
        liquidityUsd: usdAmount(market.liquidityNum) ?? usdAmount(market.liquidity),
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Search (I/O)

/** One GET with one retry (the public endpoints sometimes reset or answer with an empty body). null when both fail. */
async function getJson(url: string, fetchFn: VenueFetch, retryDelayMs = RETRY_DELAY_MS): Promise<unknown> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt && retryDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    try {
      const response = await fetchFn(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) continue;
      const text = await response.text();
      if (text.trim()) return JSON.parse(text);
    } catch {
      // retry once
    }
  }
  return null;
}

export function kalshiSearchUrl(query: string) {
  return `${KALSHI_SEARCH_URL}?query=${encodeURIComponent(query)}&page_size=10`;
}

export function polymarketSearchUrl(query: string) {
  return `${POLYMARKET_SEARCH_URL}?q=${encodeURIComponent(query)}&limit_per_type=10&events_status=active`;
}

type SearchOutcome = { markets: VenueMarket[]; ok: boolean };

async function search(
  url: string, parse: (payload: unknown) => VenueMarket[], fetchFn: VenueFetch, retryDelayMs?: number,
  cache?: SearchCache, now: () => number = Date.now,
): Promise<SearchOutcome> {
  const hit = cache?.get(url);
  if (hit && now() - hit.at < SEARCH_CACHE_MS) return { markets: parse(hit.payload), ok: true };
  const payload = await getJson(url, fetchFn, retryDelayMs);
  if (payload === null) return { markets: [], ok: false };
  if (cache) {
    cache.set(url, { at: now(), payload });
    // Bounded: oldest entries go first.
    while (cache.size > 500) cache.delete(cache.keys().next().value!);
  }
  return { markets: parse(payload), ok: true };
}

/** Open Kalshi markets for a query; [] on any failure, empty body or bad JSON. */
export async function searchKalshi(query: string, fetchFn: VenueFetch = fetch, retryDelayMs?: number): Promise<VenueMarket[]> {
  return query.trim() ? (await search(kalshiSearchUrl(query), parseKalshiSearch, fetchFn, retryDelayMs)).markets : [];
}

/** Open Polymarket markets for a query; [] on any failure, empty body or bad JSON. */
export async function searchPolymarket(query: string, fetchFn: VenueFetch = fetch, retryDelayMs?: number): Promise<VenueMarket[]> {
  return query.trim() ? (await search(polymarketSearchUrl(query), parsePolymarketSearch, fetchFn, retryDelayMs)).markets : [];
}

// ---------------------------------------------------------------------------------------------------------------
// Matching

/** Within ±7 days of the candidate's deadline (end of that UTC day, or `deadlineTime`). Unknown close date → no. */
export function deadlineCompatible(candidate: Pick<RawIntentCandidate, 'deadline' | 'deadlineTime'>, closesAt: string | null): boolean {
  if (!closesAt) return false;
  const target = deadlineMs(candidate);
  const close = Date.parse(closesAt);
  if (!Number.isFinite(target) || !Number.isFinite(close)) return false;
  return Math.abs(target - close) <= DEADLINE_WINDOW_DAYS * 86_400_000;
}

function deadlineMs(candidate: Pick<RawIntentCandidate, 'deadline' | 'deadlineTime'>) {
  return Date.parse(candidate.deadlineTime || `${candidate.deadline}T23:59:59Z`);
}

/** The best similar market among `markets`, or null. Equal scores: the close date nearest the deadline wins. Pure. */
export function pickVenueMatch(candidate: Pick<RawIntentCandidate, 'question' | 'deadline' | 'deadlineTime'>, markets: VenueMarket[]): VenueMatch | null {
  let best: { market: VenueMarket; score: number; gap: number } | null = null;
  for (const market of markets) {
    if (!deadlineCompatible(candidate, market.closesAt)) continue;
    const score = matchScore(candidate.question, market.title);
    const gap = Math.abs(Date.parse(market.closesAt!) - deadlineMs(candidate));
    if (score >= MIN_OVERLAP && (!best || score > best.score || (score === best.score && gap < best.gap))) best = { market, score, gap };
  }
  if (!best) return null;
  const { venue, url, title, yesPrice, closesAt, volume24hUsd, liquidityUsd } = best.market;
  return { venue, url, title, yesPrice, closesAt, volume24hUsd: volume24hUsd ?? null, liquidityUsd: liquidityUsd ?? null };
}

/** How long a successful public search answer is reused (shadow demand data, never a paid call). */
export const SEARCH_CACHE_MS = 15 * 60_000;
export type SearchCache = Map<string, { at: number; payload: unknown }>;
/** The process-wide cache, used when the caller passes no fetch of its own (tests pass theirs, and no cache). */
const defaultCache: SearchCache = new Map();

export type VenueDeps = { fetch?: VenueFetch; retryDelayMs?: number; cache?: SearchCache; now?: () => number };

/**
 * Searches both venues (question and topic phrases, one after the other per venue) and returns the closest match.
 * `complete` is false when any search failed after its retry: then a null match does NOT prove the question is new,
 * so the job must not show "First on Probex". Never throws.
 */
export async function checkVenues(candidate: RawIntentCandidate, deps: VenueDeps = {}): Promise<{ match: VenueMatch | null; complete: boolean }> {
  const fetchFn = deps.fetch ?? fetch;
  const cache = deps.cache ?? (deps.fetch ? undefined : defaultCache);
  try {
    const queries = venueQueries(candidate);
    const runVenue = async (url: (q: string) => string, parse: (payload: unknown) => VenueMarket[]) => {
      const outcomes: SearchOutcome[] = [];
      for (const q of queries) outcomes.push(await search(url(q), parse, fetchFn, deps.retryDelayMs, cache, deps.now));
      return outcomes;
    };
    const results = (await Promise.all([runVenue(kalshiSearchUrl, parseKalshiSearch), runVenue(polymarketSearchUrl, parsePolymarketSearch)])).flat();
    const seen = new Set<string>();
    const markets = results.flatMap((r) => r.markets).filter((m) => {
      const key = `${m.venue}|${m.url}|${m.title}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return { match: pickVenueMatch(candidate, markets), complete: queries.length > 0 && results.every((r) => r.ok) };
  } catch {
    return { match: null, complete: false };
  }
}

/** The closest similar market, or null (null may also mean a venue could not be searched: see `checkVenues`). */
export async function findVenueMatch(candidate: RawIntentCandidate, deps: VenueDeps = {}): Promise<VenueMatch | null> {
  return (await checkVenues(candidate, deps)).match;
}
