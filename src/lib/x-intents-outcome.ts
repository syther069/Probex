/**
 * Structured economic outcomes for X Intents drafts (independent audit, phase 1). Pure: no call.
 *
 * `outcomeFromDraft` reads what a draft settles on from its own question and rule (indicator identity, headline or
 * core, change basis, seasonal adjustment, vintage, the period measured, the publication moment, threshold and
 * comparator). `outcomeFromEvidence` reads the same fields from the short labels a source check returns.
 * `compareOutcomes` says, field by field, whether the evidence describes the same outcome.
 *
 * Identity is decided from a fixed list of known series, never from word overlap: an indicator this module does not
 * recognise stays `null`, and the source check then cannot confirm it exactly. A field either side leaves open is
 * `unknown`, never a match.
 */

export const OUTCOME_VERSION = 1;

export type IndicatorId =
  | 'cpi' | 'pce' | 'ppi' | 'gdp' | 'nonfarm_payrolls' | 'unemployment_rate' | 'average_hourly_earnings' | 'jolts_openings'
  | 'fed_funds_target' | 'ecb_deposit_rate' | 'ecb_main_refinancing_rate' | 'boe_bank_rate' | 'boj_policy_rate';
export type InstitutionId = 'bls' | 'bea' | 'federal_reserve' | 'ecb' | 'boe' | 'boj' | 'ons' | 'eurostat' | 'census';

export type OutcomeDefinition = {
  version: typeof OUTCOME_VERSION;
  /** Publishing institution the indicator belongs to (from the indicator, else the source name). */
  institution: InstitutionId | null;
  /** Official data series, when the text names it (a BLS series id such as CUUR0000SA0). */
  series: string | null;
  indicator: IndicatorId | null;
  /** More than one known indicator is named, so which one settles it cannot be read from the text. */
  indicatorAmbiguous: boolean;
  /** Price indices only: headline (all items) or core (less food and energy). */
  measure: 'headline' | 'core' | null;
  change: 'mom' | 'yoy' | 'qoq_annualized' | 'level' | null;
  adjustment: 'sa' | 'nsa' | null;
  vintage: 'advance' | 'preliminary' | 'second' | 'third' | 'revised' | 'final' | null;
  /** The period measured, 'YYYY-MM' or 'YYYY-Qn'. For a rate decision, the month of the meeting. */
  referencePeriod: string | null;
  /** Several different measured periods are named. */
  referencePeriodAmbiguous: boolean;
  /** The day the result is published (YYYY-MM-DD), when the text gives one. */
  publicationDate: string | null;
  /** The exact scheduled publication moment (ISO UTC), from the draft's stored release time. */
  publicationTime: string | null;
  timezone: 'UTC' | null;
  units: 'percent' | 'percentage_points' | 'basis_points' | 'thousands' | 'index' | null;
  threshold: number | null;
  comparator: 'at_or_above' | 'above' | 'at_or_below' | 'below' | 'equal' | 'raise' | 'cut' | 'hold' | null;
  /** Rate decisions quoted as a range: which end the rule reads. */
  rateBoundary: 'upper' | 'lower' | 'midpoint' | null;
  /** Host of the settlement source. */
  resolutionSource: string | null;
  /** Which release counts: the first one published, or the latest revision. */
  revisionPolicy: 'first_release' | 'latest' | null;
};

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_RE = `(${MONTHS.map((m) => (m === 'may' ? 'may' : `${m}|${m.slice(0, 3)}`)).join('|')})\\.?`;
const monthIndex = (m: string) => MONTHS.findIndex((x) => x.startsWith(m.toLowerCase().slice(0, 3))) + 1;
const pad = (n: number) => String(n).padStart(2, '0');

/** Known indicators: patterns are tried on lower-cased text. A rate decision is recognised by its rate's own name. */
const INDICATORS: { id: IndicatorId; re: RegExp; institution: InstitutionId; priceIndex?: boolean; policy?: boolean; needs?: RegExp }[] = [
  { id: 'pce', re: /\b(?:core\s+)?pce\b|\bpersonal consumption expenditures?\b/, institution: 'bea', priceIndex: true },
  { id: 'cpi', re: /\b(?:core\s+)?cpi(?:-u)?\b|\bconsumer price index\b|\bcuur0000sa0\b|\bcusr0000sa0\b/, institution: 'bls', priceIndex: true },
  { id: 'ppi', re: /\bppi\b|\bproducer price index\b/, institution: 'bls', priceIndex: true },
  { id: 'gdp', re: /\bgdp\b|\bgross domestic product\b/, institution: 'bea' },
  { id: 'nonfarm_payrolls', re: /\bnon-?farm payrolls?\b|\bnfp\b|\bpayroll employment\b|\btotal nonfarm\b/, institution: 'bls' },
  { id: 'unemployment_rate', re: /\bunemployment rate\b/, institution: 'bls' },
  { id: 'average_hourly_earnings', re: /\baverage hourly earnings\b/, institution: 'bls' },
  { id: 'jolts_openings', re: /\bjolts\b|\bjob openings\b/, institution: 'bls' },
  { id: 'fed_funds_target', re: /\bfederal funds (?:target )?(?:rate|range)\b|\bfed funds\b|\btarget range for the federal funds\b|\bfederal funds target range\b/, institution: 'federal_reserve', policy: true },
  { id: 'ecb_deposit_rate', re: /\bdeposit facility rate\b|\becb deposit rate\b/, institution: 'ecb', policy: true },
  { id: 'ecb_main_refinancing_rate', re: /\bmain refinancing (?:operations )?rate\b/, institution: 'ecb', policy: true },
  // "Bank Rate" and "policy rate" are generic words: they name these series only beside the bank itself (in the text or
  // the institution label), never "a central bank rate" or another bank's policy rate.
  { id: 'boe_bank_rate', re: /(?<!central )\bbank rate\b/, institution: 'boe', policy: true, needs: /\bbank of england\b|\bboe\b|\bmonetary policy committee\b|\bmpc\b/ },
  { id: 'boj_policy_rate', re: /\b(?:policy|short-term) (?:interest )?rate\b|\buncollateralized overnight call rate\b/, institution: 'boj', policy: true, needs: /\bbank of japan\b|\bboj\b/ },
];

const INSTITUTIONS: { id: InstitutionId; re: RegExp }[] = [
  { id: 'bls', re: /\bbls\b|\bbureau of labor statistics\b/ },
  { id: 'bea', re: /\bbea\b|\bbureau of economic analysis\b/ },
  { id: 'federal_reserve', re: /\bfederal reserve\b|\bfomc\b|\bfederal open market committee\b|\bthe fed\b|\bfederalreserve\.gov\b/ },
  { id: 'ecb', re: /\becb\b|\beuropean central bank\b|\becb\.europa\.eu\b/ },
  { id: 'boe', re: /\bbank of england\b|\bboe\b|\bmonetary policy committee\b|\bbankofengland\.co\.uk\b/ },
  { id: 'boj', re: /\bbank of japan\b|\bboj\b|\bboj\.or\.jp\b/ },
  { id: 'ons', re: /\bons\b|\boffice for national statistics\b/ },
  { id: 'eurostat', re: /\beurostat\b/ },
  { id: 'census', re: /\bcensus bureau\b/ },
];

/** The institution named in a text (first by position), or null. */
export function institutionOf(text: string): InstitutionId | null {
  const t = text.toLowerCase();
  let best: { id: InstitutionId; at: number } | null = null;
  for (const i of INSTITUTIONS) {
    const m = i.re.exec(t);
    if (m && (!best || m.index < best.at)) best = { id: i.id, at: m.index };
  }
  return best?.id ?? null;
}

function indicatorOf(t: string, context = t): { id: IndicatorId | null; ambiguous: boolean } {
  const found = new Set<IndicatorId>();
  for (const i of INDICATORS) if (i.re.test(t) && (!i.needs || i.needs.test(context))) found.add(i.id);
  // "PCE price index" and "consumer price index" are separate series, but a PCE text never needs "CPI" to be read.
  if (found.size === 1) return { id: [...found][0], ambiguous: false };
  if (found.size === 0) return { id: null, ambiguous: false };
  // A rate decision text often names the institution's own data in passing; a policy rate plus one data series is
  // still ambiguous: the rule must make clear which one settles it.
  return { id: null, ambiguous: true };
}

function measureOf(t: string, priceIndex: boolean): OutcomeDefinition['measure'] {
  if (!priceIndex) return null;
  if (/\bheadline\b|\ball[- ]items\b/.test(t) && !/\bcore\b/.test(t.replace(/\b(?:not|rather than|instead of)\s+(?:the\s+)?core\b/g, ''))) return 'headline';
  if (/\bcore\b|\b(?:less|excluding|ex(?:cl)?\.?)\s+food and energy\b/.test(t)) {
    // "headline CPI, not core CPI" names core only to rule it out.
    if (/\bheadline\b/.test(t) && /\b(?:not|rather than|instead of)\s+(?:the\s+)?core\b/.test(t)) return 'headline';
    return 'core';
  }
  return 'headline';
}

function changeOf(t: string, id: IndicatorId | null): OutcomeDefinition['change'] {
  const mom = /\bmonth[- ]over[- ]month\b|\bm\/m\b|\bmom\b|\bfrom the (?:previous|prior) month\b|\bmonthly (?:change|increase|rise|gain|rate)\b|\bseasonally adjusted (?:monthly )?(?:change|increase)\b/.test(t);
  const yoy = /\byear[- ]over[- ]year\b|\by\/y\b|\byoy\b|\b12[- ]month\b|\bannual (?:rate|inflation|change|increase)\b|\bfrom a year (?:earlier|ago)\b|\bover the (?:last|past) (?:12 months|year)\b/.test(t);
  const saar = /\bannuali[sz]ed\b|\bsaar\b/.test(t);
  if (id === 'gdp' && saar) return 'qoq_annualized';
  if (mom && !yoy) return 'mom';
  if (yoy && !mom) return 'yoy';
  if (id === 'unemployment_rate' || id === 'nonfarm_payrolls') return 'level';
  return null;
}

function adjustmentOf(t: string): OutcomeDefinition['adjustment'] {
  if (/\bnot seasonally adjusted\b|\bnon-?seasonally adjusted\b|\bunadjusted\b|\bnsa\b|\bcuur\w*/.test(t)) return 'nsa';
  if (/\bseasonally adjusted\b|\bcusr\w*/.test(t)) return 'sa';
  return null;
}

function vintageOf(t: string): OutcomeDefinition['vintage'] {
  if (/\badvance estimate\b|\badvance (?:gdp|release)\b/.test(t)) return 'advance';
  if (/\bpreliminary\b|\bflash\b/.test(t)) return 'preliminary';
  if (/\bsecond estimate\b/.test(t)) return 'second';
  if (/\bthird estimate\b/.test(t)) return 'third';
  if (/\bfinal\b(?! (?:demand|sales))/.test(t)) return 'final';
  if (/\brevised\b/.test(t)) return 'revised';
  return null;
}

/**
 * Periods named in a text, split into the period measured and the day it is published. A month with a day number
 * ("December 10, 2026", "10 December 2026") is a publication day, as is a month next to publishing words ("released in
 * December 2026", "the December 2026 release"). A bare month and year ("November 2026", "for November 2026") or a
 * quarter is a measured period.
 */
export function periodsOf(text: string): { measured: string[]; publicationDays: string[]; publicationMonths: string[] } {
  const lower = text.toLowerCase();
  const measured = new Set<string>();
  const days = new Set<string>();
  const months = new Set<string>();
  const dayRanges: [number, number][] = [];
  // Days: "December 10, 2026", "Dec. 10 2026", "10 December 2026", "2026-12-10".
  for (const m of lower.matchAll(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'g'))) {
    days.add(`${m[3]}-${pad(monthIndex(m[1]))}-${pad(Number(m[2]))}`);
    dayRanges.push([m.index, m.index + m[0].length]);
  }
  for (const m of lower.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE},?\\s+(\\d{4})\\b`, 'g'))) {
    days.add(`${m[3]}-${pad(monthIndex(m[2]))}-${pad(Number(m[1]))}`);
    dayRanges.push([m.index, m.index + m[0].length]);
  }
  for (const m of lower.matchAll(/\b(\d{4})-(\d{2})-(\d{2})(?:t[\d:.]+z?)?\b/g)) {
    days.add(`${m[1]}-${m[2]}-${m[3]}`);
    dayRanges.push([m.index, m.index + m[0].length]);
  }
  const inDay = (i: number) => dayRanges.some(([a, b]) => i >= a && i < b);
  const PUBLISH_BEFORE = /\b(?:published|publishes|publication|released?|releases|issued|due|scheduled|out|announced|reported)\s+(?:on|in|during|for|at)?\s*(?:early|mid|late)?[- ]?$/;
  const PUBLISH_AFTER = /^\s*(?:release|publication|report date|calendar|schedule|press release|meeting)\b/;
  for (const m of lower.matchAll(new RegExp(`\\b${MONTH_RE},?\\s+(\\d{4})\\b`, 'g'))) {
    if (inDay(m.index)) continue;
    const key = `${m[2]}-${pad(monthIndex(m[1]))}`;
    const before = lower.slice(Math.max(0, m.index - 30), m.index);
    const after = lower.slice(m.index + m[0].length, m.index + m[0].length + 30);
    if (PUBLISH_BEFORE.test(before) || PUBLISH_AFTER.test(after)) months.add(key);
    else measured.add(key);
  }
  for (const m of lower.matchAll(/\b(?:q([1-4])\s*(\d{4})|(\d{4})\s*q([1-4])|(first|second|third|fourth) quarter(?: of)?\s+(\d{4}))\b/g)) {
    const q = m[1] ?? m[4] ?? String(['first', 'second', 'third', 'fourth'].indexOf(m[5] ?? '') + 1);
    measured.add(`${m[2] ?? m[3] ?? m[6]}-Q${q}`);
  }
  return { measured: [...measured], publicationDays: [...days], publicationMonths: [...months] };
}

export function thresholdOf(t: string): Pick<OutcomeDefinition, 'threshold' | 'comparator' | 'units'> {
  const num = '(-?\\d+(?:\\.\\d+)?)';
  const pick = (re: RegExp, comparator: OutcomeDefinition['comparator']) => {
    const m = re.exec(t);
    if (!m) return null;
    const unit = m[2] ?? '';
    const units: OutcomeDefinition['units'] = /percentage points?|pp\b/.test(unit) ? 'percentage_points' : /basis points?|bps?\b/.test(unit) ? 'basis_points'
      : /%|percent/.test(unit) ? 'percent' : /thousand|k\b/.test(unit) ? 'thousands' : null;
    return { threshold: Number(m[1]), comparator, units };
  };
  return pick(new RegExp(`\\bat or above\\s+${num}\\s*(%|percent|percentage points?|basis points?|bps?|thousand|k)?`), 'at_or_above')
    ?? pick(new RegExp(`\\b(?:above|more than|greater than|higher than|exceeds?)\\s+${num}\\s*(%|percent|percentage points?|basis points?|bps?|thousand|k)?`), 'above')
    ?? pick(new RegExp(`\\bat or below\\s+${num}\\s*(%|percent|percentage points?|basis points?|bps?|thousand|k)?`), 'at_or_below')
    ?? pick(new RegExp(`\\b(?:below|less than|under|lower than)\\s+${num}\\s*(%|percent|percentage points?|basis points?|bps?|thousand|k)?`), 'below')
    ?? (/\b(?:raise|raises|increase|increases|hike|hikes)\b/.test(t) ? { threshold: null, comparator: 'raise', units: null }
      : /\b(?:cut|cuts|lower|lowers|reduce|reduces)\b/.test(t) ? { threshold: null, comparator: 'cut', units: null }
        : /\b(?:hold|holds|leave|leaves|unchanged|maintain|maintains)\b/.test(t) ? { threshold: null, comparator: 'hold', units: null }
          : { threshold: null, comparator: null, units: null });
}

const hostOf = (url: string | null | undefined): string | null => {
  try {
    return url ? new URL(url).hostname.toLowerCase().replace(/^www\./, '') : null;
  } catch {
    return null;
  }
};

type DraftLike = { question: string; rule: string; sourceName?: string; sourceUrl?: string; releaseTime?: string | null; deadlineTime?: string | null; deadline?: string };

/** What a draft settles on, read from its own wording and stored times. */
export function outcomeFromDraft(c: DraftLike): OutcomeDefinition {
  const text = `${c.question}\n${c.rule}`;
  const t = text.toLowerCase();
  const { id, ambiguous } = indicatorOf(t);
  const def = id ? INDICATORS.find((i) => i.id === id) : undefined;
  const p = periodsOf(text);
  const release = c.releaseTime && Number.isFinite(Date.parse(c.releaseTime)) ? new Date(Date.parse(c.releaseTime)).toISOString().replace('.000Z', 'Z') : null;
  let referencePeriod: string | null = null;
  let referencePeriodAmbiguous = false;
  if (def?.policy) {
    // A rate decision is about one meeting: the month of the decision (release, else the day named, else the close).
    const day = release?.slice(0, 10) ?? p.publicationDays[0] ?? c.deadline ?? null;
    referencePeriod = day ? day.slice(0, 7) : null;
  } else if (p.measured.length === 1) referencePeriod = p.measured[0];
  else if (p.measured.length > 1) referencePeriodAmbiguous = true;
  const series = /\b(cu[us]r0000sa0(?:l1e)?)\b/i.exec(text)?.[1]?.toUpperCase() ?? null;
  const boundary = /\bupper (?:bound|end|limit)\b/.test(t) ? 'upper' : /\blower (?:bound|end|limit)\b/.test(t) ? 'lower' : /\bmidpoint\b/.test(t) ? 'midpoint' : null;
  return {
    version: OUTCOME_VERSION,
    institution: def?.institution ?? institutionOf(`${c.sourceName ?? ''} ${t}`),
    series,
    indicator: id,
    indicatorAmbiguous: ambiguous,
    measure: measureOf(t, Boolean(def?.priceIndex)),
    change: changeOf(t, id),
    adjustment: adjustmentOf(t),
    vintage: vintageOf(t),
    referencePeriod,
    referencePeriodAmbiguous,
    publicationDate: release?.slice(0, 10) ?? (p.publicationDays.length === 1 ? p.publicationDays[0] : null),
    publicationTime: release,
    timezone: release ? 'UTC' : /\butc\b/.test(t) ? 'UTC' : null,
    ...thresholdOf(t),
    rateBoundary: def?.policy ? boundary : null,
    resolutionSource: hostOf(c.sourceUrl),
    revisionPolicy: /\b(?:first|initial) (?:release|print|estimate)\b|\bas first published\b|\bregardless of (?:later )?revisions?\b/.test(t) ? 'first_release'
      : /\blatest (?:revision|vintage|data)\b|\bas revised\b/.test(t) ? 'latest' : null,
  };
}

/** The same fields, read from a source check's short labels (institution, indicator, period). */
export function outcomeFromEvidence(e: { institution: string | null; indicator: string | null; referencePeriod: string | null }): Pick<
  OutcomeDefinition, 'institution' | 'indicator' | 'indicatorAmbiguous' | 'measure' | 'change' | 'adjustment' | 'vintage' | 'referencePeriod' | 'referencePeriodAmbiguous'
> {
  const ind = (e.indicator ?? '').toLowerCase();
  const { id, ambiguous } = indicatorOf(ind, `${ind}\n${(e.institution ?? '').toLowerCase()}`);
  const def = id ? INDICATORS.find((i) => i.id === id) : undefined;
  const periods = e.referencePeriod ? periodsOf(e.referencePeriod) : null;
  // The label is the period itself: a month with a day (a meeting date) still names its month.
  const all = periods ? [...periods.measured, ...periods.publicationMonths, ...periods.publicationDays.map((d) => d.slice(0, 7))] : [];
  const distinct = [...new Set(all)];
  return {
    institution: e.institution ? institutionOf(e.institution) : (def?.institution ?? null),
    indicator: id,
    indicatorAmbiguous: ambiguous,
    measure: e.indicator ? measureOf(ind, Boolean(def?.priceIndex)) : null,
    change: e.indicator ? changeOf(ind, id) : null,
    adjustment: e.indicator ? adjustmentOf(ind) : null,
    vintage: e.indicator ? vintageOf(ind) : null,
    referencePeriod: distinct.length === 1 ? distinct[0] : null,
    referencePeriodAmbiguous: distinct.length > 1,
  };
}

export type OutcomeField = 'indicator' | 'measure' | 'change' | 'adjustment' | 'vintage' | 'referencePeriod' | 'institution';
export type FieldComparison = { field: OutcomeField; status: 'match' | 'mismatch' | 'unknown'; draft: string | null; evidence: string | null };

/**
 * Field by field: equal values match, different values mismatch, anything either side leaves open is unknown. Headline
 * is the default reading of a price index, so evidence that says only "CPI" for a headline draft matches, and "core CPI"
 * does not. A change basis, adjustment or vintage the draft names but the evidence does not stays unknown.
 */
export function compareOutcomes(draft: OutcomeDefinition, evidence: ReturnType<typeof outcomeFromEvidence>): FieldComparison[] {
  const cmp = (field: OutcomeField, a: string | null, b: string | null, optional = false): FieldComparison | null => {
    if (a === null && b === null) return optional ? null : { field, status: 'unknown', draft: a, evidence: b };
    if (a === null || b === null) return optional && a === null ? null : { field, status: 'unknown', draft: a, evidence: b };
    return { field, status: a === b ? 'match' : 'mismatch', draft: a, evidence: b };
  };
  return [
    cmp('indicator', draft.indicator, evidence.indicator),
    cmp('measure', draft.measure, evidence.measure, true),
    cmp('change', draft.change, evidence.change, true),
    cmp('adjustment', draft.adjustment, evidence.adjustment, true),
    cmp('vintage', draft.vintage, evidence.vintage, true),
    cmp('referencePeriod', draft.referencePeriod, evidence.referencePeriod),
    cmp('institution', draft.institution, evidence.institution, true),
  ].filter((x): x is FieldComparison => x !== null);
}

/** A known scheduled economic release or rate decision: one that must have an exact publication moment. */
export function isScheduledEconomic(o: OutcomeDefinition): boolean {
  return o.indicator !== null;
}
