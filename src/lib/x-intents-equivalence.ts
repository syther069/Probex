/**
 * X Intents equivalent-market check (V2 Stage C, spec 2.5). Pure and deterministic: no call.
 *
 * Only a structural match is "equivalent": the same kind, settlement site, close and outcome terms, and for events the
 * same dates, numbers, names and normalised words. Anything less is at most "related", a flag and never a block. The spec's semantic comparison would be a paid call; it is left
 * out. There is no watchlist status in the store, so a watchlisted candidate cannot be compared yet.
 */
import { deadlineMs, directionOf, numbersIn, officialSite, outcomeTypeOf } from '@/lib/x-intents-rules';
import type { IntentStatus, RawIntentCandidate, VenueMatch } from '@/lib/x-intents-types';

type Env = Record<string, string | undefined>;

export type Comparable = Pick<RawIntentCandidate, 'kind' | 'question' | 'rule' | 'deadline' | 'sourceUrl'> & {
  deadlineTime?: string | null;
  symbol?: string | null;
  threshold?: number | null;
  watchWord?: string | null;
};
/** An intent to compare against: stored (with its status), or 'batch' for one accepted earlier in the same run. */
export type ExistingIntent = Comparable & { id: string; status: IntentStatus | 'batch'; decidedAt?: string | null };
export type Relation = 'equivalent' | 'related' | 'distinct';
export type EquivalenceResult = {
  relation: Relation;
  /** True when the match is one that must not be drafted again (see `BLOCKING`). */
  blocking: boolean;
  match: { id: string; status: ExistingIntent['status']; question: string } | null;
  reasons: string[];
};

/** How long a rejection blocks an equivalent re-draft. The spec says "recently"; 14 days is a guess. */
export const DEFAULT_REJECTED_WINDOW_DAYS = 14;
const BLOCKING: ReadonlySet<ExistingIntent['status']> = new Set(['draft', 'approved', 'published', 'batch']);
/** Shared question words for a likely duplicate (every structural key equal, wording different). Tuned on one pair. */
const MIN_EVENT_OVERLAP = 0.4;
/** Shared question words that flag two events as related whatever their site or date. */
const RELATED_OVERLAP = 0.5;

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
// A month with a day or a year ("December 8-9, 2026", "Dec 20", "December 2026"), a day before a month, an ISO date, a year.
const DATES = [
  new RegExp(`\\b${MONTH}\\.?\\s+\\d{1,2}(?:\\s*[-–]\\s*\\d{1,2})?(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b`, 'gi'),
  new RegExp(`\\b${MONTH}\\.?,?\\s+\\d{4}\\b`, 'gi'),
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}\\b(?:,?\\s+\\d{4})?`, 'gi'),
  /\b\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?\b/g,
  /\b(?:19|20)\d{2}\b/g,
];
const STOP = new Set(['will', 'the', 'a', 'an', 'of', 'on', 'by', 'in', 'at', 'to', 'for', 'its', 'it', 'be', 'is', 'are', 'and', 'or', 'with', 'from',
  'as', 'that', 'this', 'any', 'before', 'after', 'than', 'least', 'most', 'above', 'below', 'or', 'more', 'less', 'end', 'its', 'their', 'per']);
const ALIAS: Record<string, string> = {
  fed: 'federalreserve', fomc: 'federalreserve', btc: 'bitcoin', eth: 'ethereum', sol: 'solana',
  cut: 'cut', cuts: 'cut', lower: 'cut', lowers: 'cut', reduce: 'cut', reduces: 'cut', decrease: 'cut', decreases: 'cut',
  raise: 'raise', raises: 'raise', hike: 'raise', hikes: 'raise', increase: 'raise', increases: 'raise',
};

const host = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  } catch {
    return null;
  }
};
const siteOf = (c: Comparable, env: Env) => officialSite(c.sourceUrl, env) ?? host(c.sourceUrl);
const closeDay = (c: Comparable) => {
  const t = deadlineMs({ deadline: c.deadline, deadlineTime: c.deadlineTime ?? null });
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
};
const stripDates = (text: string) => DATES.reduce((t, re) => t.replace(re, ' '), text);

/** The dates and years a question names, in one form ("Dec 9, 2026" and "2026-12-09" both read 12:9-2026). */
function dateKeys(question: string): string[] {
  const keys: string[] = [];
  DATES.reduce((t, re) => t.replace(re, (m) => {
    const digits = m.match(/\d+/g) ?? [];
    const iso = /^\d{4}-\d{2}-\d{2}/.test(m);
    const month = iso ? Number(digits[1]) : MONTHS.findIndex((x) => m.toLowerCase().includes(x.slice(0, 3))) + 1;
    const rest = iso ? [String(Number(digits[2])), digits[0]] : digits.map((d) => String(Number(d)));
    keys.push(`${month || ''}:${rest.join('-')}`);
    return ' ';
  }), question);
  return keys;
}
const normalWords = (text: string) => text
  .replace(/['’]s\b/g, '')
  .replace(/\bfederal reserve\b/gi, 'federalreserve')
  .replace(/\b(\d+)-([a-z])\b/gi, '$1$2')
  .toLowerCase()
  .split(/[^a-z0-9.]+/)
  .map((w) => w.replace(/^\.+|\.+$/g, ''))
  .map((w) => ALIAS[w] ?? w)
  .map((w) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
  .filter((w) => w.length > 1 && !STOP.has(w) && !MONTHS.includes(w) && !/^[\d.]+$/.test(w));

/** Content words of a question, dates removed, aliases and simple plurals folded. */
function words(question: string): Set<string> {
  return new Set(normalWords(stripDates(question)));
}
/** Capitalised words (names, places), less the source site's own labels ("SEC" for sec.gov). */
function names(question: string, siteLabels: Set<string>): Set<string> {
  const caps = stripDates(question).replace(/^\s*\S+/, ' ').match(/\b[A-Z][A-Za-z0-9-]*/g) ?? [];
  return new Set(normalWords(caps.join(' ')).filter((w) => !siteLabels.has(w)));
}
const overlap = (a: Set<string>, b: Set<string>) => {
  const union = new Set([...a, ...b]);
  return union.size ? [...a].filter((w) => b.has(w)).length / union.size : 0;
};
const sameSet = (a: Iterable<unknown>, b: Iterable<unknown>) => {
  const x = [...new Set(a)].map(String).sort().join('|');
  return x === [...new Set(b)].map(String).sort().join('|');
};
const questionNumbers = (q: string) => numbersIn(stripDates(q), false);

/** How two drafts' outcomes relate. Reasons say which key differed. */
export function compareOutcomes(a: Comparable, b: Comparable, env: Env = process.env): { relation: Relation; reasons: string[] } {
  if (a.kind !== b.kind) return { relation: 'distinct', reasons: ['different kinds'] };
  const sameDay = closeDay(a) !== null && closeDay(a) === closeDay(b);

  if (a.kind === 'price') {
    if ((a.symbol ?? '').toUpperCase() !== (b.symbol ?? '').toUpperCase()) return { relation: 'distinct', reasons: ['different assets'] };
    const sameTime = deadlineMs({ deadline: a.deadline, deadlineTime: a.deadlineTime ?? null }) === deadlineMs({ deadline: b.deadline, deadlineTime: b.deadlineTime ?? null });
    const sameLevel = a.threshold === b.threshold;
    if (sameTime && sameLevel) return { relation: 'equivalent', reasons: ['same asset, threshold and observation time'] };
    if (sameTime) return { relation: 'distinct', reasons: ['another threshold at the same time (a ladder step)'] };
    if (sameLevel) return { relation: 'related', reasons: ['same asset and threshold at another time'] };
    return { relation: 'distinct', reasons: ['another threshold and time'] };
  }

  const site = siteOf(a, env);
  const sameSite = site !== null && site === siteOf(b, env);
  if (a.kind === 'word_watch') {
    const sameWord = (a.watchWord ?? '').trim().toLowerCase() === (b.watchWord ?? '').trim().toLowerCase();
    if (sameSite && sameDay) {
      return sameWord ? { relation: 'equivalent', reasons: ['same document, date and word'] } : { relation: 'distinct', reasons: ['another word in the same document'] };
    }
    return sameSite && sameWord ? { relation: 'related', reasons: ['same word and source on another date'] } : { relation: 'distinct', reasons: ['another document or word'] };
  }

  const wordsA = words(a.question);
  const wordsB = words(b.question);
  const shared = overlap(wordsA, wordsB);
  const labels = new Set((site ?? '').split('.'));
  const namesA = names(a.question, labels);
  const namesB = names(b.question, labels);
  const differ: string[] = [];
  if (!sameSite) differ.push('another settlement site');
  if (!sameDay) differ.push('another close date');
  if (!sameSet(questionNumbers(a.question), questionNumbers(b.question))) differ.push('other numbers');
  if (!sameSet(dateKeys(a.question), dateKeys(b.question))) differ.push('other dates named');
  if (!sameSet(directionOf(a.question), directionOf(b.question))) differ.push('another direction');
  if (!sameSet(outcomeTypeOf(a.question), outcomeTypeOf(b.question))) differ.push('another outcome type');
  if (!sameSet(namesA, namesB)) differ.push('another name or place');
  if (!differ.length && sameSet(wordsA, wordsB)) return { relation: 'equivalent', reasons: ['same site, close date, dates, numbers, names and words'] };
  // Every key matches but the wording differs: a qualifier ("core", "year over year") can change the outcome, so this
  // is a likely duplicate for a person to look at, never a block.
  if (!differ.length && shared >= MIN_EVENT_OVERLAP) {
    return { relation: 'related', reasons: [`likely duplicate: same site, close date, dates, numbers and names; shared words ${shared.toFixed(2)}`] };
  }
  if (shared < MIN_EVENT_OVERLAP) differ.push(`few shared words (${shared.toFixed(2)})`);
  if (!differ.length) differ.push('other words');
  if ((sameSite && sameDay) || shared >= RELATED_OVERLAP) return { relation: 'related', reasons: differ };
  return { relation: 'distinct', reasons: differ };
}

/**
 * How a venue market found by the keyword search relates to a draft (spec 7.2). Only the venue's title and close time
 * are known, so 'equivalent' means the title names the same numbers, direction and outcome type, shares most of its
 * words, and the market closes on the same UTC day; the venue's rules, source and void terms are never compared, and the
 * reasons say so. Anything less is 'related' (the search already required a similar title and a nearby close date).
 */
export function venueEquivalence(
  c: Pick<Comparable, 'kind' | 'question' | 'deadline' | 'deadlineTime'>, v: Pick<VenueMatch, 'title' | 'closesAt'>,
): { relation: 'equivalent' | 'related'; reasons: string[] } {
  const titleOnly = 'title only: the venue rules, source and void terms are not compared';
  const draftDay = closeDay({ ...c, rule: '', sourceUrl: '' });
  const venueMs = v.closesAt ? Date.parse(v.closesAt) : NaN;
  const differ: string[] = [];
  if (!Number.isFinite(venueMs)) differ.push('the venue close time is unknown');
  else if (new Date(venueMs).toISOString().slice(0, 10) !== draftDay) differ.push('another close day');
  if (!sameSet(questionNumbers(c.question), questionNumbers(v.title))) differ.push('other numbers');
  if (!sameSet(directionOf(c.question), directionOf(v.title))) differ.push('another direction');
  if (!sameSet(outcomeTypeOf(c.question), outcomeTypeOf(v.title))) differ.push('another outcome type');
  const shared = overlap(words(c.question), words(v.title));
  if (shared < MIN_EVENT_OVERLAP) differ.push(`few shared words (${shared.toFixed(2)})`);
  return differ.length
    ? { relation: 'related', reasons: [...differ, titleOnly] }
    : { relation: 'equivalent', reasons: ['same numbers, direction, outcome type and close day', titleOnly] };
}

/**
 * The closest existing intent: a blocking equivalent first, then any equivalent, then a related one. Draft, approved,
 * published, an earlier draft in this run and a rejection within the window block; an older rejection, an expired or a
 * failed intent only flag (a re-draft there can be legitimate).
 */
export function findEquivalent(
  c: Comparable,
  existing: ExistingIntent[],
  opts: { now: Date; env?: Env; rejectedWindowDays?: number },
): EquivalenceResult {
  const windowMs = (opts.rejectedWindowDays ?? DEFAULT_REJECTED_WINDOW_DAYS) * 86_400_000;
  const blocks = (e: ExistingIntent) => BLOCKING.has(e.status)
    || (e.status === 'rejected' && !!e.decidedAt && opts.now.getTime() - Date.parse(e.decidedAt) <= windowMs);
  let best: EquivalenceResult = { relation: 'distinct', blocking: false, match: null, reasons: [] };
  let bestRank = 0;
  for (const e of existing) {
    const { relation, reasons } = compareOutcomes(c, e, opts.env ?? process.env);
    if (relation === 'distinct') continue;
    const blocking = relation === 'equivalent' && blocks(e);
    const rank = blocking ? 3 : relation === 'equivalent' ? 2 : 1;
    if (rank <= bestRank) continue;
    bestRank = rank;
    best = {
      relation, blocking, match: { id: e.id, status: e.status, question: e.question },
      reasons: [`${relation} to ${e.status} intent ${e.id}: "${e.question}"`, ...reasons],
    };
  }
  return best;
}

/**
 * The live price duplicate rule: two price markets with the same coin, threshold and exact time are one market, however
 * they are worded (the oracle reads one CoinGecko price for both). Null when the draft is not a complete price draft.
 */
export function priceTwinKey(c: Pick<Comparable, 'kind' | 'symbol' | 'threshold' | 'deadline' | 'deadlineTime'>): string | null {
  if (c.kind !== 'price' || !c.symbol?.trim() || typeof c.threshold !== 'number' || !c.deadlineTime) return null;
  const t = Date.parse(c.deadlineTime);
  return Number.isFinite(t) ? `${c.symbol.trim().toUpperCase()}|${c.threshold}|${t}` : null;
}
