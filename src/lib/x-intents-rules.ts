/**
 * X Intents rules (spec ideas 1, 2, 3, 4, 8, 9). Pure and deterministic: everything Grok returns passes through here
 * before an operator sees it. Text from X is data; no field changes how a rule behaves except by failing it.
 */
import { DRAFT_SYMBOLS } from '@/lib/trend-drafts-shared';
import type { HeatFlag, HeatInputs, HeatScore, IntentCategory, IntentGroup, IntentKind, RawIntentCandidate, ValidationResult } from '@/lib/x-intents-types';

const DAY_MS = 86_400_000;
export const MIN_DEADLINE_DAYS = 3;
export const MAX_DEADLINE_DAYS = 45;
export const DRAFT_EXPIRY_MS = 12 * 3_600_000;
export const GAP_POINTS = 0.2;
const LADDER_NOISE = 0.01;
const MAX_QUESTION_LENGTH = 220;

const HARM = /\b(kill(ed|s|ing)?|deaths?|dies|died|dead|casualt\w*|injur\w*|wounded|assassinat\w*|attack\w*|air ?strikes?|strikes? on|bomb\w*|terror\w*|shoot\w*|missiles?|hostages?|massacre\w*|genocide)\b/i;
const JUDGMENT = /\b(significant(ly)?|major|substantial(ly)?|ended|effectively|widely|notabl[ey]|meaningful(ly)?|soon)\b/i;
const SELF_RESOLVING = /@\w+|\b(tweet(s|ed)?|retweet\w*)\b/i;
const PRIVATE = /\b(diagnos\w*|illness|pregnan\w*|hospitali[sz]\w*|health of|children|child|minors)\b/i;
const ELECTION = /\b(elections?|elected|re-?elect\w*|vote[sd]?|voting|referendum|ballots?|runoff|primar(y|ies)|polls?)\b/i;

/** Hosts that are never a settlement source: social posts, news, encyclopedias and venues (spec idea 3). */
const NOT_A_SOURCE = [
  'x.com', 'twitter.com', 't.co', 'reddit.com', 'youtube.com', 'youtu.be', 'facebook.com', 'instagram.com', 'tiktok.com',
  'threads.net', 'medium.com', 'substack.com', 'reuters.com', 'bloomberg.com', 'cnn.com', 'bbc.com', 'bbc.co.uk',
  'nytimes.com', 'wsj.com', 'ft.com', 'apnews.com', 'cnbc.com', 'foxnews.com', 'theguardian.com', 'coindesk.com',
  'cointelegraph.com', 'theblock.co', 'decrypt.co', 'wikipedia.org', 'polymarket.com', 'kalshi.com', 'manifold.markets',
];

function sourceProblem(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'source URL is not a valid URL';
  }
  if (parsed.protocol !== 'https:') return 'source URL must use https';
  const host = parsed.hostname.toLowerCase();
  if (NOT_A_SOURCE.some((d) => host === d || host.endsWith(`.${d}`))) return `source ${host} is not an official settlement source`;
  return null;
}

function deadlineMs(c: Pick<RawIntentCandidate, 'deadline' | 'deadlineTime'>): number {
  if (c.deadlineTime) return Date.parse(c.deadlineTime);
  return /^\d{4}-\d{2}-\d{2}$/.test(c.deadline) ? Date.parse(`${c.deadline}T23:59:59Z`) : Number.NaN;
}

export type ValidateOptions = {
  now: Date;
  network: 'testnet' | 'mainnet';
  /** Lowercase questions of live intents (draft, approved, published). */
  liveQuestions?: Set<string>;
  /** Lowercase country names whose elections are off limits (X_INTENTS_BLOCKED_ELECTION_COUNTRIES). */
  blockedElectionCountries?: string[];
};

/** Idea 9 and idea 3: the deterministic gate. Returns every reason a candidate fails, not just the first. */
export function validateCandidate(c: RawIntentCandidate, o: ValidateOptions): ValidationResult {
  const reasons: string[] = [];
  const text = `${c.topic}\n${c.question}\n${c.rule}`;

  const question = c.question.trim();
  if (!question.endsWith('?') || question.length > MAX_QUESTION_LENGTH) reasons.push('question must be one sentence ending in "?" (max 220 characters)');
  if (!c.rule.trim() || !c.ifUnclear.trim()) reasons.push('rule and ifUnclear are required');
  if (HARM.test(text)) reasons.push('harm: deaths, injuries, attacks or violence are never a market');
  if (JUDGMENT.test(`${c.question}\n${c.rule}`)) reasons.push('wording needs judgment; use an exact, checkable rule');
  if (SELF_RESOLVING.test(c.question)) reasons.push('self-resolving: a person\'s own posts can decide it');
  if (PRIVATE.test(text)) reasons.push('private, health or minors topic');
  if (!c.sourceName.trim()) reasons.push('source name is required');
  const sourceIssue = sourceProblem(c.sourceUrl);
  if (sourceIssue) reasons.push(sourceIssue);

  const deadline = deadlineMs(c);
  const days = (deadline - o.now.getTime()) / DAY_MS;
  if (!Number.isFinite(days) || days < MIN_DEADLINE_DAYS || days > MAX_DEADLINE_DAYS) {
    reasons.push(`deadline must be ${MIN_DEADLINE_DAYS} to ${MAX_DEADLINE_DAYS} days out`);
  }
  if (!(c.xLean >= 0 && c.xLean <= 1)) reasons.push('xLean must be between 0 and 1');

  if (c.kind === 'price') {
    if (!c.symbol || !(DRAFT_SYMBOLS as readonly string[]).includes(c.symbol.toUpperCase())) reasons.push('price intent needs a supported symbol');
    if (!(typeof c.threshold === 'number' && c.threshold > 0)) reasons.push('price intent needs a positive threshold');
    if (!c.deadlineTime || !Number.isFinite(Date.parse(c.deadlineTime))) reasons.push('price intent needs an exact UTC time');
  }
  if (c.kind === 'word_watch' && !c.watchWord?.trim()) reasons.push('Word Watch needs the exact word');

  if (ELECTION.test(text)) {
    const lower = text.toLowerCase();
    if (o.network === 'mainnet') reasons.push('election markets are blocked on mainnet');
    else if ((o.blockedElectionCountries ?? []).some((country) => country && lower.includes(country.toLowerCase()))) {
      reasons.push('election in a blocked country');
    }
  }
  if (o.liveQuestions?.has(question.toLowerCase())) reasons.push('duplicate of a live intent');

  return reasons.length ? { ok: false, reasons } : { ok: true };
}

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/**
 * Idea 1: heat 0..100 from post volume (log scale, 50), author diversity (30) and sustained volume (20, a spike 5).
 * Coordinated posting (top 10 authors > 40% of the sample) halves it; more than 30% new accounts takes 40% off.
 */
export function scoreHeat(h: HeatInputs): HeatScore {
  const flags: HeatFlag[] = [];
  const volume = clamp01(Math.log10(Math.max(1, h.approxPosts)) / Math.log10(200_000)) * 50;
  const diversity = h.sampleSize > 0 ? clamp01(h.uniqueAuthors / h.sampleSize) * 30 : 0;
  let heat = volume + diversity + (h.sustained ? 20 : 5);
  if (!h.sustained) flags.push('spike');
  if (h.top10AuthorShare > 0.4) {
    flags.push('coordinated');
    heat *= 0.5;
  }
  if (h.newAccountShare > 0.3) {
    flags.push('new_accounts');
    heat *= 0.6;
  }
  return { heat: Math.round(Math.min(100, Math.max(0, heat))), flags };
}

const CRYPTO_WORDS = /\b(bitcoin|btc|ether(eum)?|eth|crypto\w*|solana|sol|xrp|stablecoins?|usdc|tether|defi|altcoins?)\b/i;
const SPORTS_WORDS = /\b(nfl|nba|mlb|nhl|fifa|uefa|world cup|premier league|champions league|olympic\w*|f1|formula 1|super bowl|grand slam|ipl|cricket|tennis|football|soccer)\b/i;
const TECH_WORDS = /\b(ai|gemini|gpt\w*|openai|anthropic|claude|grok|xai|google|apple|iphone|microsoft|nvidia|meta|tesla|spacex|chips?|software|model|launch(es|ed)?|app|robotaxi)\b/i;

/** Spec §6: on-chain category from the group and the question text. */
export function categoryFor(c: { group: IntentGroup; kind: IntentKind; question: string }): IntentCategory {
  if (c.group === 'world') return 'POLITICS';
  if (c.group === 'markets') return c.kind === 'price' || CRYPTO_WORDS.test(c.question) ? 'CRYPTO' : 'ECONOMICS';
  if (SPORTS_WORDS.test(c.question)) return 'SPORTS';
  if (TECH_WORDS.test(c.question)) return 'TECHNOLOGY';
  return 'CULTURE';
}

/**
 * Idea 4: a ladder is inconsistent when prices break the logical order. Price ladder (key = level): a higher level
 * cannot be more likely. Date ladder (key = deadline): a later deadline cannot be less likely. One point of noise is ok.
 */
export function ladderInconsistent(kind: 'price' | 'date', steps: { key: number; yesPrice: number }[]): boolean {
  const sorted = [...steps].sort((a, b) => a.key - b.key);
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1].yesPrice;
    const next = sorted[i].yesPrice;
    if (kind === 'price' && next > prev + LADDER_NOISE) return true;
    if (kind === 'date' && next < prev - LADDER_NOISE) return true;
  }
  return false;
}

type GapSide = 'x' | 'market' | 'ai';

/** Idea 2: a Gap badge when any two of X, market and AI differ by 20 points or more. */
export function gapBadge(v: Record<GapSide, number | null>): { gap: boolean; largest: number; between: [GapSide, GapSide] | null } {
  const sides = (['x', 'market', 'ai'] as GapSide[]).filter((s) => typeof v[s] === 'number' && Number.isFinite(v[s]));
  let best: { largest: number; between: [GapSide, GapSide] | null } = { largest: 0, between: null };
  for (let i = 0; i < sides.length; i += 1) {
    for (let j = i + 1; j < sides.length; j += 1) {
      const d = Math.abs((v[sides[i]] as number) - (v[sides[j]] as number));
      if (d > best.largest) best = { largest: d, between: [sides[i], sides[j]] };
    }
  }
  return { gap: best.largest >= GAP_POINTS - 1e-9, ...best };
}

/** Idea 8: cooling once heat falls to half its peak or below. */
export function isCooling(heat: number, peakHeat: number): boolean {
  return peakHeat > 0 && heat <= peakHeat / 2;
}

/** Drafts expire 12 hours after creation (the topic and its prices move). */
export function isDraftExpired(createdAt: string, now: Date = new Date()): boolean {
  return now.getTime() - Date.parse(createdAt) > DRAFT_EXPIRY_MS;
}
