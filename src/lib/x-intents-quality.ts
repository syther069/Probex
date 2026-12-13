/**
 * X Intents market quality score (V2 Stage C, spec phases 5.2, 6, 7.2 and 8). Pure and deterministic: Grok supplies
 * estimates, this module does the arithmetic. Every component keeps its points, the part that could not be assessed
 * (`unknown`, never counted as low), its basis (measured, estimated or missing) and its reasons. A decision is given only
 * when the unknown part cannot move the score into another band; otherwise it is "incomplete".
 */
import { deadlineMs, sampleAdequate, sourceAllowed, titleRuleProblems } from '@/lib/x-intents-rules';
import type { HeatScore, RawIntentCandidate, VenueMatch } from '@/lib/x-intents-types';
import { addCalendarYearUtc } from '@/lib/x-intents-window';

export const QUALITY_SCORE_VERSION = 'x-intents-quality-1';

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
 * Spec 7.2. 'equivalent' needs the event, direction, threshold, time, source and void rules checked; today's venue
 * match is keywords plus a nearby deadline, so it is at most 'related'. An incomplete search stays unknown.
 */
export type VenueRelation = 'equivalent' | 'related' | 'none' | 'incomplete';
export function venueRelation(match: VenueMatch | null, searchComplete: boolean): VenueRelation {
  if (match) return 'related';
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
};

const distinct = (list: string[] | undefined) => new Set((list ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean)).size;
const RELATIVE_WORDS = /\b(?:at or above|at or below|or more|or less|or higher|or fewer|or lower)\b/gi;
// Whole month names or their usual abbreviations ("market" and "decide" are not months; "may" only before a day number),
// an ISO date, a year, or a scheduled event word.
const NAMED_TIME = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?|\bmay\s+\d{1,2}\b|\b\d{4}-\d{2}-\d{2}\b|\b(?:19|20)\d{2}\b|\b(?:today|tomorrow|this (?:week|month|year|season)|meeting|season|quarter|q[1-4])\b/i;

function disagreement(c: RawIntentCandidate): QualityComponent {
  const reasons: string[] = [];
  let points = 0;
  let unknown = 0;
  // The parser turns an omitted list into [], so "none on either side" cannot be told apart from "not reported":
  // both empty is unknown, never a measured 0. One side empty with the other filled is a measured one-sided debate.
  if (distinct(c.yesArguments) + distinct(c.noArguments) === 0) {
    unknown += 12;
    reasons.push('arguments for each side were not reported');
  } else {
    const yes = Math.min(2, distinct(c.yesArguments));
    const no = Math.min(2, distinct(c.noArguments));
    points += 3 * (yes + no);
    reasons.push(`${distinct(c.yesArguments)} distinct YES and ${distinct(c.noArguments)} distinct NO arguments (2 each wanted)`);
  }
  if (c.xLeanState === 'available' && c.xLean !== null) {
    const minority = Math.min(c.xLean, 1 - c.xLean);
    points += minority >= 0.25 ? 8 : minority >= 0.15 ? 5 : minority >= 0.05 ? 2 : 0;
    reasons.push(`smaller side holds ${Math.round(minority * 100)}% of expressed opinion`);
  } else {
    unknown += 8;
    reasons.push(`opinion split not trusted (${c.xLeanState})`);
  }
  return { key: 'disagreement', max: 20, points, unknown, basis: points === 0 && unknown === 20 ? 'missing' : 'estimated', reasons };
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

function settlement(c: RawIntentCandidate, env: Record<string, string | undefined>): QualityComponent {
  const reasons: string[] = [];
  let points = 0;
  if (sourceAllowed(c.sourceUrl, env)) points += 4;
  else reasons.push('source is not on the allowed list');
  if (/\bYES\b/.test(c.rule)) points += 3;
  else reasons.push('the rule states no explicit YES condition');
  if (c.ifUnclear.trim()) points += 2;
  if (c.deadlineTime || c.releaseTime) points += 3;
  else reasons.push('no exact observation time');
  points += c.kind === 'price' ? 3 : 2;
  reasons.push(c.kind === 'price' ? 'settled by the price oracle' : 'settled by an operator proposal with a dispute window');
  return { key: 'settlement', max: 15, points, unknown: 0, basis: 'measured', reasons };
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
  const relation = venueRelation(input.venue, input.venueSearchComplete);
  const lengthBand = questionLengthBand(c.question);
  const problems = titleRuleProblems(c.question, c.rule);
  const horizon = horizonFor(deadlineMs(c), now.getTime());
  const scheduled = c.kind !== 'price' && Boolean(c.releaseTime);

  const components: QualityComponent[] = [
    disagreement(c),
    { key: 'momentum', max: 15, points: 0, unknown: 15, basis: 'missing', reasons: ['growth against a baseline is not measured yet (multi-window discovery)'] },
    relation === 'related'
      ? { key: 'demand', max: 15, points: 6, unknown: 9, basis: 'estimated', reasons: ['a similar market trades elsewhere; its recent volume and Probex interest are not measured'] }
      : relation === 'none'
        ? { key: 'demand', max: 15, points: 0, unknown: 9, basis: 'measured', reasons: ['no similar market elsewhere; Probex interest is not measured'] }
        : { key: 'demand', max: 15, points: 0, unknown: 15, basis: 'missing', reasons: ['the venue search did not complete'] },
    clarity(c, lengthBand, problems),
    settlement(c, env),
    sustained(c, heat),
    relation === 'none'
      ? { key: 'originality', max: 5, points: 5, unknown: 0, basis: 'measured', reasons: ['no similar market on Kalshi or Polymarket'] }
      : relation === 'related'
        ? { key: 'originality', max: 5, points: 1, unknown: 0, basis: 'measured', reasons: ['a similar market exists elsewhere'] }
        : { key: 'originality', max: 5, points: 0, unknown: 5, basis: 'missing', reasons: ['the venue search did not complete'] },
    scheduled
      ? { key: 'upcoming', max: 5, points: 5, unknown: 0, basis: 'measured', reasons: ['a scheduled publication falls before the deadline'] }
      : { key: 'upcoming', max: 5, points: 0, unknown: 5, basis: 'missing', reasons: ['expected developments are not assessed yet (debate extraction)'] },
  ];

  const hardRejections = [...problems];
  if (!horizon) hardRejections.push('outcome horizon is outside 24 hours to under one year');
  const lower = components.reduce((s, x) => s + x.points, 0);
  const upper = lower + components.reduce((s, x) => s + x.unknown, 0);
  const decision = hardRejections.length ? 'reject'
    : qualityBand(lower) === qualityBand(upper) ? qualityBand(lower) : 'incomplete';
  return { version: QUALITY_SCORE_VERSION, components, lower, upper, decision, hardRejections, horizon, lengthBand, venueRelation: relation };
}
