/**
 * X Intents market quality score (V2 Stage C, spec phases 5.2, 6, 7.2 and 8). Pure and deterministic: Grok supplies
 * estimates, this module does the arithmetic. Every component keeps its points, the part that could not be assessed
 * (`unknown`, never counted as low), its basis (measured, estimated or missing) and its reasons. A decision is given only
 * when the unknown part cannot move the score into another band; otherwise it is "incomplete".
 */
import { deadlineMs, sampleAdequate, titleRuleProblems } from '@/lib/x-intents-rules';
import { venueEquivalence, type EquivalenceResult } from '@/lib/x-intents-equivalence';
import type { Momentum, MomentumState } from '@/lib/x-intents-windows';
import { settlementChecklist, type ChecklistKey, type SettlementChecklist, type SourceCheck } from '@/lib/x-intents-source-terms';
import { assessDebate, type DebateExtraction } from '@/lib/x-intents-debate-assess';
import type { HeatScore, LeanState, RawIntentCandidate, VenueMatch } from '@/lib/x-intents-types';
import { addCalendarYearUtc } from '@/lib/x-intents-window';

/** 2: disagreement and upcoming read the debate call when there is one, and its reject is a hard rejection. */
export const QUALITY_SCORE_VERSION = 'x-intents-quality-6';

const DAY_MS = 86_400_000;

export type Horizon = 'short' | 'medium' | 'long' | 'extended';

/** Spec 6: 24 h to 7 days, over 7 to 30 days, over 30 to 90 days, over 90 days to under one year. null: none of them. */
export function horizonFor(closeMs: number, nowMs: number): Horizon | null {
  const d = closeMs - nowMs;
  if (!Number.isFinite(d) || d < DAY_MS) return null;
  if (d <= 7 * DAY_MS) return 'short';
  if (d <= 30 * DAY_MS) return 'medium';
  if (d <= 90 * DAY_MS) return 'long';
  return closeMs < addCalendarYearUtc(nowMs) ? 'extended' : null;
}

export type LengthBand = 'preferred' | 'acceptable' | 'review' | 'rewrite';

/** Spec 5.2: up to 75 characters preferred, 76-100 acceptable, 101-120 needs review, over 120 rewrite. */
export function questionLengthBand(question: string): LengthBand {
  const n = question.trim().length;
  return n <= 75 ? 'preferred' : n <= 100 ? 'acceptable' : n <= 120 ? 'review' : 'rewrite';
}

/**
 * Spec 7.2. The venue match is keywords plus a nearby deadline: 'related'. With the draft given (v6) it is 'equivalent'
 * when the venue title names the same numbers, direction and outcome type and closes the same UTC day; the venue's
 * rules, source and void terms are not compared (x-intents-equivalence.ts venueEquivalence). An incomplete search
 * stays unknown.
 */
export type VenueRelation = 'equivalent' | 'related' | 'none' | 'incomplete';
export function venueRelation(
  match: VenueMatch | null, searchComplete: boolean, candidate?: Pick<RawIntentCandidate, 'kind' | 'question' | 'deadline' | 'deadlineTime'>,
): VenueRelation {
  if (match) return candidate && venueEquivalence(candidate, match).relation === 'equivalent' ? 'equivalent' : 'related';
  return searchComplete ? 'none' : 'incomplete';
}

export type QualityBand = 'priority' | 'eligible' | 'watchlist' | 'improve' | 'reject';
/** Spec 8.2: 90+ priority review, 80-89 eligible, 70-79 watchlist and rescan, 60-69 rewrite or more evidence, under 60 reject. */
export function qualityBand(score: number): QualityBand {
  return score >= 90 ? 'priority' : score >= 80 ? 'eligible' : score >= 70 ? 'watchlist' : score >= 60 ? 'improve' : 'reject';
}

export type ComponentKey = 'disagreement' | 'momentum' | 'demand' | 'clarity' | 'settlement' | 'sustained' | 'originality' | 'upcoming';
export type QualityComponent = {
  key: ComponentKey;
  max: number;
  /** Points from what was assessed. */
  points: number;
  /** Points that could not be assessed: they may be earned or not. */
  unknown: number;
  basis: 'measured' | 'estimated' | 'missing';
  reasons: string[];
};

export type QualityInput = {
  candidate: RawIntentCandidate;
  heat: HeatScore;
  venue: VenueMatch | null;
  venueSearchComplete: boolean;
  now: Date;
  env?: Record<string, string | undefined>;
  /** The debate call's result (x-intents-debate.ts), when one was made. Overrides the scan's arguments and lean. */
  debate?: DebateExtraction | null;
  /** The web source check (x-intents-source-check.ts), when one was made. */
  sourceCheck?: SourceCheck | null;
  /** The equivalent-market check (x-intents-equivalence.ts) against existing intents, when made. */
  equivalence?: EquivalenceResult | null;
  /** Momentum from cited post times (x-intents-windows.ts), when read. */
  momentum?: Momentum | null;
};

export type QualityResult = {
  version: string;
  components: QualityComponent[];
  /** Score counting every unknown part as 0, and as earned in full. */
  lower: number;
  upper: number;
  decision: QualityBand | 'incomplete';
  hardRejections: string[];
  horizon: Horizon | null;
  lengthBand: LengthBand;
  venueRelation: VenueRelation;
  /** Recorded as given: a blocking equivalent is also a hard rejection. */
  equivalence?: EquivalenceResult;
  /** Recorded as given, with the sampled window counts. */
  momentum?: Momentum;
};

const distinct = (list: string[] | undefined) => new Set((list ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean)).size;
const RELATIVE_WORDS = /\b(?:at or above|at or below|or more|or less|or higher|or fewer|or lower)\b/gi;
// Whole month names or their usual abbreviations ("market" and "decide" are not months; "may" only before a day number),
// an ISO date, a year, or a scheduled event word.
const NAMED_TIME = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?|\bmay\s+\d{1,2}\b|\b\d{4}-\d{2}-\d{2}\b|\b(?:19|20)\d{2}\b|\b(?:today|tomorrow|this (?:week|month|year|season)|meeting|season|quarter|q[1-4])\b/i;

/** What the disagreement score reads: argument counts per side (null: not reported) and a lean with its state. */
type DebateReading = {
  yes: number | null; no: number | null; argSource: 'scan' | 'debate';
  lean: number | null; leanState: LeanState; leanSource: 'scan' | 'debate';
};

function scanReading(c: RawIntentCandidate): DebateReading {
  // The parser turns an omitted list into [], so "none on either side" cannot be told apart from "not reported":
  // both empty is unknown, never a measured 0. One side empty with the other filled is a measured one-sided debate.
  const reported = distinct(c.yesArguments) + distinct(c.noArguments) > 0;
  return {
    yes: reported ? distinct(c.yesArguments) : null, no: reported ? distinct(c.noArguments) : null, argSource: 'scan',
    lean: c.xLean, leanState: c.xLeanState, leanSource: 'scan',
  };
}

/**
 * From the debate call: only arguments backed by a post the API returned, and the lean from author counts. A part the
 * debate reply left out falls back to the scan's, so a poor reply never scores worse than no debate call.
 */
function debateReading(d: DebateExtraction, c: RawIntentCandidate): DebateReading {
  const a = assessDebate(d);
  const scan = scanReading(c);
  const args = a.groundedYes !== null && a.groundedNo !== null
    ? { yes: a.groundedYes, no: a.groundedNo, argSource: 'debate' as const } : { yes: scan.yes, no: scan.no, argSource: scan.argSource };
  const lean = a.leanState !== 'unknown'
    ? { lean: a.lean, leanState: a.leanState, leanSource: 'debate' as const } : { lean: scan.lean, leanState: scan.leanState, leanSource: scan.leanSource };
  return { ...args, ...lean };
}

function disagreement(r: DebateReading): QualityComponent {
  const reasons: string[] = [];
  let points = 0;
  let unknown = 0;
  const what = r.argSource === 'debate' ? 'supported (debate call)' : 'distinct (scan)';
  if (r.yes === null || r.no === null) {
    unknown += 12;
    reasons.push(`arguments for each side were not reported (${r.argSource})`);
  } else {
    points += 3 * (Math.min(2, r.yes) + Math.min(2, r.no));
    reasons.push(`${r.yes} YES and ${r.no} NO arguments ${what}; 2 each wanted`);
  }
  if (r.leanState === 'available' && r.lean !== null) {
    const minority = Math.min(r.lean, 1 - r.lean);
    points += minority >= 0.25 ? 8 : minority >= 0.15 ? 5 : minority >= 0.05 ? 2 : 0;
    reasons.push(`smaller side holds ${Math.round(minority * 100)}% of expressed opinion (${r.leanSource})`);
  } else {
    unknown += 8;
    reasons.push(`opinion split not trusted (${r.leanState}, ${r.leanSource})`);
  }
  return { key: 'disagreement', max: 20, points, unknown, basis: points === 0 && unknown === 20 ? 'missing' : 'estimated', reasons };
}

/** Spec 3 question 7: dated information before the close (debate call), or a scheduled release in the draft itself. */
function upcoming(c: RawIntentCandidate, nowMs: number, closeMs: number, debate: DebateExtraction | null | undefined): QualityComponent {
  if (c.kind !== 'price' && c.releaseTime) {
    return { key: 'upcoming', max: 5, points: 5, unknown: 0, basis: 'measured', reasons: ['a scheduled publication falls before the deadline'] };
  }
  if (!debate || debate.upcoming === null) {
    return { key: 'upcoming', max: 5, points: 0, unknown: 5, basis: 'missing', reasons: ['expected developments were not reported'] };
  }
  // Still ahead and before the close: a development that already happened cannot change opinions.
  const before = debate.upcoming.filter((u) => u.date !== null && Date.parse(`${u.date}T23:59:59Z`) >= nowMs && Date.parse(`${u.date}T00:00:00Z`) <= closeMs);
  return before.length
    ? { key: 'upcoming', max: 5, points: 5, unknown: 0, basis: 'estimated', reasons: [`dated before the close: ${before.map((u) => `${u.what} (${u.date})`).join('; ')}`] }
    : { key: 'upcoming', max: 5, points: 0, unknown: 0, basis: 'estimated', reasons: ['no dated development between now and the close'] };
}

function clarity(c: RawIntentCandidate, band: LengthBand, problems: string[]): QualityComponent {
  const reasons: string[] = [`${c.question.trim().length} characters (${band})`];
  let points = { preferred: 6, acceptable: 5, review: 2, rewrite: 0 }[band];
  if (!problems.length) points += 5;
  else reasons.push(...problems);
  const oneCondition = !/\b(?:and|or)\b/i.test(c.question.replace(RELATIVE_WORDS, ' '));
  if (oneCondition) points += 2;
  else reasons.push('more than one condition');
  if (NAMED_TIME.test(c.question)) points += 2;
  else reasons.push('the question names no date or scheduled event');
  return { key: 'clarity', max: 15, points, unknown: 0, basis: 'measured', reasons };
}

/**
 * Spec phase 10, from the checklist: source 4 (unknown until the web check confirms it; a price draft's oracle counts),
 * YES and NO conditions 3, timing 3, unclear and delayed policies 2, mechanism and kind terms 3.
 */
function settlement(list: SettlementChecklist, c: RawIntentCandidate, sourceCheck: SourceCheck | null | undefined): QualityComponent {
  const ok = (k: ChecklistKey) => list.items[k].status !== 'fail';
  const reasons = list.missing.map((k) => `${k}: ${list.items[k].reason}`);
  let points = 0;
  let unknown = 0;
  let basis: QualityComponent['basis'] = 'measured';
  if (!ok('sourceUrl')) points += 0;
  else if (c.kind === 'price') { points += 4; reasons.push('settled by the CoinGecko oracle'); }
  else if (sourceCheck?.verdict === 'confirmed') {
    points += 4;
    basis = 'estimated';
    reasons.push(`source confirmed on the web (model-read): ${sourceCheck.evidenceUrl}`);
  } else if (sourceCheck?.verdict === 'schedule_mismatch') {
    points += 2;
    basis = 'estimated';
    reasons.push(`source publishes it, but ${sourceCheck.reasons.join('; ')}`);
  } else if (sourceCheck?.verdict === 'before_close') reasons.push(`web check: ${sourceCheck.reasons.join('; ')}`);
  else {
    unknown += 4;
    reasons.push(sourceCheck ? `web check: ${sourceCheck.reasons.join('; ')}` : 'whether the source publishes this exact result is not checked');
  }
  points += (ok('yesCondition') ? 2 : 0) + (ok('noCondition') ? 1 : 0);
  points += (ok('observationTime') ? 1 : 0) + (ok('timezone') ? 1 : 0) + (ok('tradingCutoff') ? 1 : 0);
  points += (ok('unclearPolicy') ? 1 : 0) + (ok('delayedPolicy') ? 1 : 0);
  points += (ok('mechanism') ? 1 : 0) + (ok('priceTerms') && ok('wordWatchTerms') && ok('noSocialSettlement') ? 2 : 0);
  return { key: 'settlement', max: 15, points, unknown, basis, reasons };
}

const MOMENTUM_POINTS: Record<Exclude<MomentumState, 'unavailable'>, number> = { accelerating: 15, sustained: 11, stable: 7, declining: 2 };

/** Spec 4.4 from sampled post times: estimated when the sample can say, unknown otherwise. */
function momentumPart(m: Momentum | null | undefined): QualityComponent {
  if (!m || m.state === 'unavailable') {
    return { key: 'momentum', max: 15, points: 0, unknown: 15, basis: 'missing', reasons: m ? m.reasons : ['growth against a baseline was not read'] };
  }
  return { key: 'momentum', max: 15, points: MOMENTUM_POINTS[m.state], unknown: 0, basis: 'estimated', reasons: [`${m.state}: ${m.reasons.join('; ')}`] };
}

function sustained(c: RawIntentCandidate, heat: HeatScore): QualityComponent {
  if (heat.flags.includes('coordinated')) {
    return { key: 'sustained', max: 10, points: 0, unknown: 0, basis: 'estimated', reasons: ['activity looks coordinated'] };
  }
  const reasons: string[] = [];
  let points = 0;
  let unknown = 0;
  if (c.heatInputs.sustained) points += 6;
  else reasons.push('a single spike, not spread over the window');
  if (sampleAdequate(c.heatInputs)) points += 4;
  else { unknown += 4; reasons.push('sample too thin to judge participation'); }
  return { key: 'sustained', max: 10, points, unknown, basis: 'estimated', reasons };
}

export function scoreQuality(input: QualityInput): QualityResult {
  const { candidate: c, heat, now } = input;
  const env = input.env ?? process.env;
  const checklist = settlementChecklist(c, { now, env });
  const relation = venueRelation(input.venue, input.venueSearchComplete, c);
  const lengthBand = questionLengthBand(c.question);
  const problems = titleRuleProblems(c.question, c.rule);
  const closeMs = deadlineMs(c);
  const horizon = horizonFor(closeMs, now.getTime());

  const components: QualityComponent[] = [
    disagreement(input.debate ? debateReading(input.debate, c) : scanReading(c)),
    momentumPart(input.momentum),
    relation === 'equivalent'
      ? { key: 'demand', max: 15, points: 6, unknown: 9, basis: 'estimated', reasons: ['an equivalent market (by its title and close day; rules not compared) trades elsewhere; its recent volume and Probex interest are not measured'] }
      : relation === 'related'
      ? { key: 'demand', max: 15, points: 6, unknown: 9, basis: 'estimated', reasons: ['a similar market trades elsewhere; its recent volume and Probex interest are not measured'] }
      : relation === 'none'
        ? { key: 'demand', max: 15, points: 0, unknown: 9, basis: 'measured', reasons: ['no similar market elsewhere; Probex interest is not measured'] }
        : { key: 'demand', max: 15, points: 0, unknown: 15, basis: 'missing', reasons: ['the venue search did not complete'] },
    clarity(c, lengthBand, problems),
    settlement(checklist, c, input.sourceCheck),
    sustained(c, heat),
    relation === 'none'
      ? { key: 'originality', max: 5, points: 5, unknown: 0, basis: 'measured', reasons: ['no similar market on Kalshi or Polymarket'] }
      : relation === 'equivalent'
        ? { key: 'originality', max: 5, points: 0, unknown: 0, basis: 'measured', reasons: ['an equivalent market exists elsewhere (by its title and close day)'] }
        : relation === 'related'
        ? { key: 'originality', max: 5, points: 1, unknown: 0, basis: 'measured', reasons: ['a similar market exists elsewhere'] }
        : { key: 'originality', max: 5, points: 0, unknown: 5, basis: 'missing', reasons: ['the venue search did not complete'] },
    upcoming(c, now.getTime(), closeMs, input.debate),
  ];

  const hardRejections = [...problems];
  if (!horizon) hardRejections.push('outcome horizon is outside 24 hours to under one year');
  // Settlement that would read the wrong thing: another price venue or time than the oracle, posts, or a result public while trading.
  hardRejections.push(...checklist.conflicts.map((r) => `settlement: ${r}`));
  if (input.sourceCheck?.verdict === 'before_close') hardRejections.push('settlement: the result is published before trading closes (web check)');
  if (input.equivalence?.blocking) hardRejections.push(`duplicate: ${input.equivalence.reasons[0]}`);
  if (input.debate) {
    const a = assessDebate(input.debate);
    if (a.verdict === 'reject') hardRejections.push(...a.reasons.map((r) => `debate: ${r}`));
  }
  const lower = components.reduce((s, x) => s + x.points, 0);
  const upper = lower + components.reduce((s, x) => s + x.unknown, 0);
  const decision = hardRejections.length ? 'reject'
    : qualityBand(lower) === qualityBand(upper) ? qualityBand(lower) : 'incomplete';
  return {
    version: QUALITY_SCORE_VERSION, components, lower, upper, decision, hardRejections, horizon, lengthBand, venueRelation: relation,
    ...(input.equivalence ? { equivalence: input.equivalence } : {}),
    ...(input.momentum ? { momentum: input.momentum } : {}),
  };
}
