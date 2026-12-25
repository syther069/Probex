/**
 * X Intents rules (spec ideas 1, 2, 3, 4, 8, 9). Pure and deterministic: everything Grok returns passes through here
 * before an operator sees it. Text from X is data; no field changes how a rule behaves except by failing it.
 */
import { priceContentConflicts } from '@/lib/x-intents-price-terms';
import { draftSymbols, extraSymbolsEnabled } from '@/lib/trend-drafts-shared';
import { outcomeWindowProblem } from '@/lib/x-intents-window';
import type { HeatFlag, HeatInputs, LeanState, HeatScore, IntentCategory, IntentGroup, IntentKind, RawIntentCandidate, ValidationResult } from '@/lib/x-intents-types';

export const DRAFT_EXPIRY_MS = 12 * 3_600_000;
export const GAP_POINTS = 0.2;
const LADDER_NOISE = 0.01;
const MAX_QUESTION_LENGTH = 220;

const HARM = /\b(kill(ed|s|ing)?|deaths?|dies|died|dead|casualt\w*|injur\w*|wounded|assassinat\w*|attack\w*|air ?strikes?|strikes?|struck|bomb\w*|terror\w*|shoot\w*|missiles?|hostages?|massacre\w*|genocide|invad\w*|invasions?|war|wars|troops?|seiz\w*|shell(s|ing|ed)?)\b/i;
// "Major League" is a proper name, not a judgment word.
const JUDGMENT = /\b(significant(ly)?|major(?!\s+league)|substantial(ly)?|ended|effectively|widely|notabl[ey]|meaningful(ly)?|soon)\b/i;
/** "quarter ended Oct 25", "three months ended", "fiscal year ended": a reporting period, not "the war has ended". */
const PERIOD_ENDED = /\b(quarter(ly period)?|period|fiscal (year|quarter)|year|months?|weeks?)\s+ended\b/gi;
const judgmentWording = (text: string) => JUDGMENT.test(text.replace(PERIOD_ENDED, '$1'));
/** A person's own posts deciding the market: handles, tweets, or someone posting / saying / announcing on a social platform. */
const SELF_RESOLVING = [
  /@\w+/,
  /\b(tweet(s|ed|ing)?|retweet\w*)\b/i,
  /\b(posts?|posted|posting|says?|said|saying|announces?|announced|announcing|writes?|wrote|repl(y|ies|ied))\b[^.?!]{0,60}\b(on|to|via)\s+(x|twitter|truth social|social media|threads|instagram|bluesky|facebook|tiktok|telegram)\b/i,
  /\b(he|she|they|who)\s+(posts?|posted|says|said|writes|wrote|tweets?)\b/i,
];
const PRIVATE = /\b(diagnos\w*|illness|pregnan\w*|hospitali[sz]\w*|health|children|child|minors)\b/i;
const ELECTION = /\b(elections?|elected|re-?elect\w*|vote[sd]?|voting|referendum|ballots?|runoff|primar(y|ies)|polls?)\b/i;

/** Hosts that are never a settlement source: social posts, news, encyclopedias and venues (spec idea 3). */
const NOT_A_SOURCE = [
  'x.com', 'twitter.com', 't.co', 'reddit.com', 'youtube.com', 'youtu.be', 'facebook.com', 'instagram.com', 'tiktok.com',
  'threads.net', 'medium.com', 'substack.com', 'reuters.com', 'bloomberg.com', 'cnn.com', 'bbc.com', 'bbc.co.uk',
  'nytimes.com', 'wsj.com', 'ft.com', 'apnews.com', 'cnbc.com', 'foxnews.com', 'theguardian.com', 'coindesk.com',
  'cointelegraph.com', 'theblock.co', 'decrypt.co', 'wikipedia.org', 'polymarket.com', 'kalshi.com', 'manifold.markets',
];

/**
 * Spec §4: event and Word Watch sources come from an allowlist. Government and intergovernmental TLDs match by suffix;
 * the curated hosts below (and X_INTENTS_EXTRA_SOURCE_HOSTS) match exactly or as a parent domain. Keep this list short:
 * a host belongs here only if it publishes the outcome itself (central banks, statistics and election offices, leagues,
 * exchanges, company newsrooms).
 */
const OFFICIAL_SUFFIXES = [/\.gov$/, /^gov\.[a-z]{2}$/, /\.gov\.[a-z]{2}$/, /\.gob\.[a-z]{2}$/, /\.gouv\.[a-z]{2}$/, /\.int$/, /\.mil$/, /(^|\.)europa\.eu$/];
const OFFICIAL_HOSTS = [
  // Central banks and statistics offices outside government TLDs.
  'bankofengland.co.uk', 'boj.or.jp', 'bankofcanada.ca', 'snb.ch', 'bis.org', 'imf.org', 'worldbank.org', 'ons.gov.uk',
  // Election offices outside government TLDs.
  'servel.cl', 'eci.gov.in',
  // Leagues and federations.
  'nfl.com', 'nba.com', 'mlb.com', 'nhl.com', 'fifa.com', 'uefa.com', 'olympics.com', 'premierleague.com', 'formula1.com',
  'iplt20.com', 'icc-cricket.com', 'atptour.com', 'wtatennis.com', 'ncaa.com', 'collegefootballplayoff.com',
  'wimbledon.com', 'usopen.org', 'rolandgarros.com', 'ausopen.com',
  // Awards organisers, which publish their own winners.
  'thegameawards.com', 'oscars.org', 'grammy.com', 'emmys.com', 'goldenglobes.com',
  // Exchanges.
  'nasdaq.com', 'nyse.com', 'cmegroup.com', 'lseg.com',
  // Company newsrooms and release pages.
  'apple.com', 'microsoft.com', 'blog.google', 'abc.xyz', 'nvidia.com', 'openai.com', 'anthropic.com', 'tesla.com',
  'spacex.com', 'meta.com', 'amazon.com', 'rockstargames.com', 'nintendo.com', 'playstation.com', 'xbox.com',
];

/** Single public pages that are the record themselves: a benchmark's own ranking and Bitcoin's difficulty history. Not the rest of the site. */
const OFFICIAL_PAGES = [{ host: 'arena.ai', path: '/leaderboard/' }, { host: 'mempool.space', path: '/graphs/mining/hashrate-difficulty' }];

export const hostMatches = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

function extraHosts(env: Record<string, string | undefined>): string[] {
  return (env.X_INTENTS_EXTRA_SOURCE_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
}

/** True when an https URL's host is a government TLD, a curated official host, or an env extra (exact or parent domain). */
export function sourceAllowed(url: string, env: Record<string, string | undefined> = process.env): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (OFFICIAL_SUFFIXES.some((re) => re.test(host))) return true;
  if (OFFICIAL_PAGES.some((p) => host === p.host && parsed.pathname.startsWith(p.path))) return true;
  return [...OFFICIAL_HOSTS, ...extraHosts(env)].some((d) => hostMatches(host, d));
}

/**
 * The official site an allowed source lives on, for checking that evidence comes from the same publisher: the allowlist
 * entry it matched, else its government domain (bls.gov, ons.gov.uk, ecb.europa.eu). A bare government root such as
 * gov.uk or europa.eu is returned as is and must then match exactly, never its other publishers. Null when not allowed.
 */
export function officialSite(url: string, env: Record<string, string | undefined> = process.env): string | null {
  if (!sourceAllowed(url, env)) return null;
  const host = new URL(url).hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  const listed = [...OFFICIAL_HOSTS, ...extraHosts(env)].find((d) => hostMatches(host, d));
  if (listed) return listed;
  const labels = host.split('.');
  if (/^gov\.[a-z]{2}$/.test(host) || host === 'europa.eu') return host;
  if (/\.(gov|gob|gouv)\.[a-z]{2}$/.test(host) || host.endsWith('.europa.eu')) return labels.slice(-3).join('.');
  return labels.slice(-2).join('.');
}

function sourceProblem(url: string, kind: IntentKind, env: Record<string, string | undefined>): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'source URL is not a valid URL';
  }
  if (parsed.protocol !== 'https:') return 'source URL must use https';
  const host = parsed.hostname.toLowerCase();
  // Event and Word Watch settle by a person reading the source: allowlist only.
  if (kind !== 'price') return sourceAllowed(url, env) ? null : 'source host is not on the official-source allowlist';
  // Price intents settle from the price oracle; the named page is display only, but never a social, news or venue site.
  if (NOT_A_SOURCE.some((d) => hostMatches(host, d))) return `source ${host} is not an official settlement source`;
  return null;
}

/** When a candidate closes: its exact time, else the end of its UTC deadline date. NaN when unreadable. */
export function deadlineMs(c: Pick<RawIntentCandidate, 'deadline' | 'deadlineTime'>): number {
  if (c.deadlineTime) return Date.parse(c.deadlineTime);
  return /^\d{4}-\d{2}-\d{2}$/.test(c.deadline) ? Date.parse(`${c.deadline}T23:59:59Z`) : Number.NaN;
}

/**
 * The NO branch of a rule ("NO if it is below 80,000", "NO otherwise ...") may use the other direction; only the YES side
 * is checked. Only an explicit branch counts, and only in the rule: a bare "NO drop below" is still an inverted condition.
 */
const NO_BRANCH = /\bNO\s+(?:if|when|otherwise)\b[^.;]*/g;
const INVERTING = /\b(below|under|fall|falls|fell|falling|drop|drops|dropped|dropping|less than|lower than)\b/i;
const AT_OR_ABOVE = /at or above\s+(?:us)?\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|m|b)?\b/gi;

function namesThreshold(text: string, threshold: number): boolean {
  for (const m of text.matchAll(AT_OR_ABOVE)) {
    const scale = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? '').toLowerCase() as 'k' | 'm' | 'b'] ?? 1;
    const n = Number(m[1].replace(/,/g, '')) * scale;
    if (Number.isFinite(n) && Math.abs(n - threshold) <= Math.max(1e-9, threshold * 1e-9)) return true;
  }
  return false;
}

/**
 * The price oracle always settles YES when the price is at or above the threshold. The question and the rule must both
 * say "at or above <threshold>" and must not contain wording that reads the other way.
 */
export function priceWordingOk(c: { question: string; rule: string; threshold?: number | null }): boolean {
  if (!(typeof c.threshold === 'number' && c.threshold > 0)) return false;
  const yesSide = [c.question, c.rule.replace(NO_BRANCH, '')];
  return yesSide.every((t) => !INVERTING.test(t)) && [c.question, c.rule].every((t) => namesThreshold(t, c.threshold as number));
}

/** Price venues the oracle does not read. The CoinGecko price settles every price market. */
const OTHER_PRICE_VENUES = /\b(coinbase|binance|kraken|bitstamp|nasdaq|nyse|bloomberg|yahoo finance|tradingview|coinmarketcap|bitfinex|okx|bybit|kucoin|cme)\b/i;

/**
 * A price draft that names another venue (in its question, rule, source name or page) promises a settlement source the
 * market never reads: the oracle takes the CoinGecko price. Null when it names none.
 */
export function priceVenueProblem(c: { question: string; rule: string; sourceName?: string; sourceUrl?: string }): string | null {
  // An asset's own name is not a venue: "Binance Coin" is BNB (CoinGecko id binancecoin).
  const text = [c.question, c.rule, c.sourceName ?? '', c.sourceUrl ?? ''].join('\n').replace(/\bbinance[ -]?coin\b/gi, 'BNB');
  const venue = text.match(OTHER_PRICE_VENUES)?.[1];
  return venue ? `names ${venue[0].toUpperCase()}${venue.slice(1).toLowerCase()} but price markets settle from the CoinGecko price` : null;
}

// Spec 5.4: the title and the rule must describe the same outcome. Inclusive phrases are removed before looking for the
// strict ones, so "at or above" never reads as "above".
const INCLUSIVE_UP = /\b(?:at or above|at least|or more|or higher|no less than|(?:greater|more|higher) than or equal to|equal to or (?:greater|more|higher) than)\b|>=|≥/gi;
const INCLUSIVE_DOWN = /\b(?:at or below|at most|or less|or fewer|or lower|no more than|(?:less|fewer|lower) than or equal to|equal to or (?:less|fewer|lower) than)\b|<=|≤/gi;
const STRICT_UP = /\b(?:above|more than|greater than|higher than|exceed(?:s|ed|ing)?)\b|\bover(?=\s*\$?\d)/i;
const STRICT_DOWN = /\b(?:below|under|less than|fewer than|lower than)\b/i;
const REACH = /\b(?:reach(?:es|ed)?|hits?|touch(?:es|ed)?|surpass(?:es|ed)?|at any (?:time|point)|trades? (?:above|below|at or above|at or below))\b/i;
const CLOSE = /\b(?:clos(?:e|es|ed|ing) (?:at|above|below|price)|closing price|settles? (?:at|above|below))\b/i;
const RAISE = /\b(?:raise[sd]?|raising|hike[sd]?|hiking|increase[sd]?|increasing)\b/i;
const CUT = /\b(?:cuts?|cutting|lower(?:s|ed|ing)?(?!\s+than)|reduce[sd]?|reducing|decrease[sd]?)\b/i;
const RISE_IN_RULE = /\b(?:rise[sn]?|rose|rising|goes up|went up|(?:greater|higher) than|above)\b/i;
const FALL_IN_RULE = /\b(?:falls?|fell|falling|goes down|went down|(?:less|lower) than|below)\b/i;
const ANNOUNCE = /\b(?:announce[sd]?|announcing|unveil(?:s|ed|ing)?)\b/i;
const RELEASE = /\b(?:release[sd]?|releasing|launch(?:es|ed|ing)?|ships?|shipped|available|on sale)\b/i;
const WIN = /\b(?:win|wins|winning|won)\b/i;
const QUALIFY = /\bqualif(?:y|ies|ied|ying|ication)\b/i;
const NUMBER = /(\$\s*)?(\d[\d,]*(?:\.\d+)?)\s*(%|k\b|m\b|b\b|thousand\b|million\b|billion\b)?/gi;
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9 };

/** Numbers in a text, scaled ($100K is 100000); `thresholdsOnly` keeps money, percentages, scaled and 4+ digit non-years. */
export function numbersIn(text: string, thresholdsOnly: boolean): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(NUMBER)) {
    const raw = m[2].replace(/,/g, '');
    const suffix = (m[3] ?? '').toLowerCase();
    const n = Number(raw) * (SCALE[suffix] ?? 1);
    if (!Number.isFinite(n)) continue;
    const year = /^(19|20)\d{2}$/.test(raw) && !m[1] && !suffix;
    if (thresholdsOnly && !(m[1] || suffix || (n >= 1000 && !year))) continue;
    out.push(n);
  }
  return out;
}

/**
 * Where the question and the YES side of the rule disagree (spec 5.4): above vs at or above, reaching a level vs closing
 * at it, raise vs set, announce vs release, win vs qualify, and a threshold named in the question but not the rule.
 */
export function titleRuleProblems(question: string, rule: string): string[] {
  const q = question;
  const r = rule.replace(NO_BRANCH, '');
  const strictOnly = (t: string) => t.replace(INCLUSIVE_UP, ' ').replace(INCLUSIVE_DOWN, ' ');
  const has = (re: RegExp, t: string) => { re.lastIndex = 0; return re.test(t); };
  const problems: string[] = [];
  const upQ = { strict: STRICT_UP.test(strictOnly(q)), incl: has(INCLUSIVE_UP, q) };
  const upR = { strict: STRICT_UP.test(strictOnly(r)), incl: has(INCLUSIVE_UP, r) };
  if (upQ.strict && !upQ.incl && upR.incl && !upR.strict) problems.push('the question says "above" but the rule says "at or above"');
  if (upQ.incl && !upQ.strict && upR.strict && !upR.incl) problems.push('the question says "at or above" but the rule says "above"');
  const downQ = { strict: STRICT_DOWN.test(strictOnly(q)), incl: has(INCLUSIVE_DOWN, q) };
  const downR = { strict: STRICT_DOWN.test(strictOnly(r)), incl: has(INCLUSIVE_DOWN, r) };
  if (downQ.strict && !downQ.incl && downR.incl && !downR.strict) problems.push('the question says "below" but the rule says "at or below"');
  if (downQ.incl && !downQ.strict && downR.strict && !downR.incl) problems.push('the question says "at or below" but the rule says "below"');
  if (REACH.test(q) && !CLOSE.test(q) && CLOSE.test(r) && !REACH.test(r)) problems.push('the question says the level is reached at any time but the rule checks the close');
  if (CLOSE.test(q) && !REACH.test(q) && REACH.test(r) && !CLOSE.test(r)) problems.push('the question asks about the close but the rule counts any time the level is reached');
  // A rule may name the same move in other words ("rose", "fell") or as a new level above or below the old one.
  // "$250 or lower" is a comparison, not a cut: relative phrases are removed first.
  const qMove = strictOnly(q);
  const rMove = strictOnly(r);
  if (RAISE.test(qMove) && !RAISE.test(rMove) && !RISE_IN_RULE.test(r)) problems.push('the question says "raise" but the rule does not');
  if (CUT.test(qMove) && !CUT.test(rMove) && !FALL_IN_RULE.test(r)) problems.push('the question says "cut" but the rule does not');
  if (ANNOUNCE.test(q) && !RELEASE.test(q) && RELEASE.test(r) && !ANNOUNCE.test(r)) problems.push('the question says "announce" but the rule needs a release');
  if (RELEASE.test(q) && !ANNOUNCE.test(q) && ANNOUNCE.test(r) && !RELEASE.test(r)) problems.push('the question says "release" but the rule only needs an announcement');
  if (QUALIFY.test(q) && !WIN.test(q) && WIN.test(r) && !QUALIFY.test(r)) problems.push('the question says "qualify" but the rule needs a win');
  if (WIN.test(q) && !QUALIFY.test(q) && QUALIFY.test(r) && !WIN.test(r)) problems.push('the question says "win" but the rule only needs qualification');
  const ruleNumbers = numbersIn(rule, false);
  for (const n of numbersIn(q, true)) {
    if (!ruleNumbers.some((x) => Math.abs(x - n) <= Math.max(1e-9, Math.abs(n) * 1e-9))) problems.push(`the question names ${n} but the rule does not`);
  }
  return problems;
}

/**
 * Which way a text points: above / at or above / below / at or below / raise / cut, sorted. For a rule only the YES
 * side counts. Used to refuse a rewrite that changes direction.
 */
export function directionOf(text: string, isRule = false): string[] {
  const t = isRule ? text.replace(NO_BRANCH, '') : text;
  const strict = t.replace(INCLUSIVE_UP, ' ').replace(INCLUSIVE_DOWN, ' ');
  const has = (re: RegExp, x: string) => { re.lastIndex = 0; return re.test(x); };
  const out: string[] = [];
  if (STRICT_UP.test(strict)) out.push('above');
  if (has(INCLUSIVE_UP, t)) out.push('at_or_above');
  if (STRICT_DOWN.test(strict)) out.push('below');
  if (has(INCLUSIVE_DOWN, t)) out.push('at_or_below');
  if (RAISE.test(strict)) out.push('raise');
  if (CUT.test(strict)) out.push('cut');
  return out;
}

/** Which outcome a text describes: reach vs close, announce vs release, win vs qualify (YES side only for a rule). */
export function outcomeTypeOf(text: string, isRule = false): string[] {
  const t = isRule ? text.replace(NO_BRANCH, '') : text;
  const pairs: [string, RegExp][] = [['reach', REACH], ['close', CLOSE], ['announce', ANNOUNCE], ['release', RELEASE], ['win', WIN], ['qualify', QUALIFY]];
  return pairs.filter(([, re]) => re.test(t)).map(([name]) => name);
}

export type ValidateOptions = {
  now: Date;
  network: 'testnet' | 'mainnet';
  /** Lowercase questions of live intents (draft, approved, published). */
  liveQuestions?: Set<string>;
  /** Lowercase country names whose elections are off limits (X_INTENTS_BLOCKED_ELECTION_COUNTRIES). */
  blockedElectionCountries?: string[];
  /** Env for TREND_EXTRA_SYMBOLS and X_INTENTS_EXTRA_SOURCE_HOSTS; defaults to process.env. */
  env?: Record<string, string | undefined>;
};

export type WordingOptions = Pick<ValidateOptions, 'network' | 'blockedElectionCountries' | 'env'>;

/** The fields the wording checks read. A stored XIntent row fits, so operator edits can be re-checked. */
export type WordingInput = Pick<RawIntentCandidate, 'kind' | 'question' | 'rule' | 'ifUnclear' | 'sourceName' | 'sourceUrl'> & {
  topic?: string;
  deadlineTime?: string | null;
  symbol?: string | null;
  threshold?: number | null;
  watchWord?: string | null;
};

/**
 * Every check that reads text, the source or the kind's fields; no deadline window and no duplicate check.
 * The ops approve route runs it on operator-edited wording; validateCandidate runs it on everything Grok returns.
 */
export function validateWording(c: WordingInput, o: WordingOptions): ValidationResult {
  const env = o.env ?? process.env;
  const reasons: string[] = [];
  const fields = [c.topic ?? '', c.question, c.rule, c.ifUnclear, c.sourceName, c.watchWord ?? ''].join('\n');
  const settlementText = `${c.question}\n${c.rule}\n${c.ifUnclear}`;

  const question = c.question.trim();
  if (!question.endsWith('?') || question.length > MAX_QUESTION_LENGTH) reasons.push('question must be one sentence ending in "?" (max 220 characters)');
  if (!c.rule.trim() || !c.ifUnclear.trim()) reasons.push('rule and ifUnclear are required');
  if (HARM.test(fields)) reasons.push('harm: deaths, injuries, attacks or violence are never a market');
  if (judgmentWording(settlementText)) reasons.push('wording needs judgment; use an exact, checkable rule');
  if (SELF_RESOLVING.some((re) => re.test(`${c.question}\n${c.rule}`))) reasons.push('self-resolving: a person\'s own posts can decide it');
  if (PRIVATE.test(fields)) reasons.push('private, health or minors topic');
  if (!c.sourceName.trim()) reasons.push('source name is required');
  const sourceIssue = sourceProblem(c.sourceUrl, c.kind, env);
  if (sourceIssue) reasons.push(sourceIssue);

  if (c.kind === 'price') {
    const symbols = draftSymbols(extraSymbolsEnabled(env)) as readonly string[];
    if (!c.symbol || !symbols.includes(c.symbol.toUpperCase())) reasons.push('price intent needs a supported symbol');
    if (!(typeof c.threshold === 'number' && c.threshold > 0)) reasons.push('price intent needs a positive threshold');
    else if (!priceWordingOk(c)) reasons.push('price wording must say "at or above" the threshold in question and rule');
    if (!c.deadlineTime || !Number.isFinite(Date.parse(c.deadlineTime))) reasons.push('price intent needs an exact UTC time');
    const venue = priceVenueProblem(c);
    if (venue) reasons.push(`price intent ${venue}`);
    for (const clash of priceContentConflicts(c)) reasons.push(`price terms: ${clash}`);
  }
  if (c.kind === 'word_watch' && !c.watchWord?.trim()) reasons.push('Word Watch needs the exact word');

  if (ELECTION.test(fields)) {
    const lower = fields.toLowerCase();
    if (o.network === 'mainnet') reasons.push('election markets are blocked on mainnet');
    else if ((o.blockedElectionCountries ?? []).some((country) => country && lower.includes(country.toLowerCase()))) {
      reasons.push('election in a blocked country');
    }
  }
  return reasons.length ? { ok: false, reasons } : { ok: true };
}

/** Idea 9 and idea 3: the deterministic gate. Returns every reason a candidate fails, not just the first. */
export function validateCandidate(c: RawIntentCandidate, o: ValidateOptions): ValidationResult {
  const wording = validateWording(c, o);
  const reasons: string[] = wording.ok ? [] : [...wording.reasons];

  // Event and Word Watch markets close on `deadline`; an exact time must fall on that UTC date.
  if (c.kind !== 'price' && c.deadlineTime) {
    const t = Date.parse(c.deadlineTime);
    if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== c.deadline) reasons.push('deadlineTime does not match deadline');
  }
  const release = c.kind !== 'price' && c.releaseTime ? Date.parse(c.releaseTime) : Number.NaN;
  const deadline = deadlineMs(c);
  if (Number.isFinite(release) && Number.isFinite(deadline) && deadline > release) {
    reasons.push('closes after the scheduled release: trading must stop before the answer is public (set deadlineTime to the release time)');
  }
  // One shared window (x-intents-window.ts): 24 hours to 45 days, or 24 h to under a year with X_INTENTS_V2.
  const windowIssue = outcomeWindowProblem(deadline, o.now.getTime(), o.env ?? process.env);
  if (windowIssue) reasons.push(windowIssue);
  if (c.xLean !== null && !(c.xLean >= 0 && c.xLean <= 1)) reasons.push('xLean must be between 0 and 1');
  if (o.liveQuestions?.has(c.question.trim().toLowerCase())) reasons.push('duplicate of a live intent');

  return reasons.length ? { ok: false, reasons } : { ok: true };
}

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** Fewer sampled posts than this: no concentration verdict either way (plan 1.2; recorded scans sample 7 to 14). */
export const MIN_CONCENTRATION_SAMPLE = 30;

export function sampleAdequate(h: Pick<HeatInputs, 'sampleSize' | 'uniqueAuthors'>): boolean {
  return h.sampleSize >= MIN_CONCENTRATION_SAMPLE && h.uniqueAuthors > 0;
}

const known = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/**
 * Idea 1: heat 0..100 from post volume (log scale, 50), author diversity (30) and sustained volume (20, a spike 5).
 * Concentration is only judged on an adequate sample (MIN_CONCENTRATION_SAMPLE posts); a thin or missing sample gets
 * no diversity points and the thin_sample flag, so it ranks below a verified healthy one and is never called healthy.
 * Coordinated (halves heat): the top 10 authors hold more than 40% of the sample and at least 25 points more than an
 * even spread over the sample's authors would give them (10 of 15 authors evenly hold 67%, so only 92%+ counts), or
 * over 30% of posts repeat the same text. A small, busy community is not coordination; low diversity scores it down.
 * New accounts over 30% takes 40% off. One thread holding over half the sample is flagged and takes 20% off.
 */
export function scoreHeat(h: HeatInputs): HeatScore {
  const flags: HeatFlag[] = [];
  const volume = clamp01(Math.log10(Math.max(1, h.approxPosts)) / Math.log10(200_000)) * 50;
  const adequate = sampleAdequate(h);
  const diversity = adequate ? clamp01(h.uniqueAuthors / h.sampleSize) * 30 : 0;
  let heat = volume + diversity + (h.sustained ? 20 : 5);
  if (!h.sustained) flags.push('spike');
  if (!adequate) flags.push('thin_sample');
  if (adequate) {
    const evenTop10 = Math.min(1, 10 / h.uniqueAuthors);
    const concentrated = known(h.top10AuthorShare) && h.top10AuthorShare > 0.4 && h.top10AuthorShare - evenTop10 >= 0.25;
    const repeatedText = known(h.repeatedTextShare) && h.repeatedTextShare > 0.3;
    if (concentrated || repeatedText) {
      flags.push('coordinated');
      heat *= 0.5;
    }
    if (known(h.newAccountShare) && h.newAccountShare > 0.3) {
      flags.push('new_accounts');
      heat *= 0.6;
    }
  }
  if (known(h.topThreadShare) && h.topThreadShare > 0.5) {
    flags.push('single_thread');
    heat *= 0.8;
  }
  return { heat: Math.round(Math.min(100, Math.max(0, heat))), flags };
}

/** The lean's state from what Grok reported: no number is unknown, a number from a thin sample is insufficient. */
export function leanStateFor(lean: number | null, h: Pick<HeatInputs, 'sampleSize' | 'uniqueAuthors'>): LeanState {
  if (lean === null) return 'unknown';
  return sampleAdequate(h) ? 'available' : 'insufficient';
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
