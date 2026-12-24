/**
 * Pure helpers for the review details of one draft: which stored score to show, plain text for a research step and its
 * cost, and the latest current-versus-shadow shortlist. Display only: nothing here ranks, drops or approves a draft.
 */
import type { EvidenceLevel, SourceCheck } from '@/lib/x-intents-source-terms';
import type { QualityResult } from '@/lib/x-intents-quality';
import type { ResearchCost, ShadowStep } from '@/lib/x-intents-shadow';
import {
  abandoned, MAX_ATTEMPTS, type ResearchCostTally, type ResearchState, type ResearchStatus, type ResearchStep,
} from '@/lib/x-intents-research';
import type { XIntent } from '@/lib/x-intents-types';

const utc = (iso: string) => `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

export type QualityView = {
  score: QualityResult;
  /** enriched: with the Stage C research; discovery: from the scan alone. */
  source: 'enriched' | 'discovery';
  /** Why the score no longer describes the wording, or null. */
  stale: string | null;
};

export function qualityView(i: Pick<XIntent, 'evidence'>): QualityView | null {
  const e = i.evidence;
  const score = e?.shadow?.quality ?? e?.quality;
  if (!e || !score) return null;
  return {
    score,
    source: e.shadow?.quality ? 'enriched' : 'discovery',
    stale: e.editedAt ? `Out of date: the wording was edited ${utc(e.editedAt)}. This score describes the wording before the edit.` : null,
  };
}

/** A step that did not finish is named as such, never shown as a pass. */
export function stepText(s: Exclude<ShadowStep<unknown>, { status: 'done' }>): string {
  switch (s.status) {
    case 'failed': return `Failed: ${s.error}`;
    case 'refused': return `Not run: ${s.reason}`;
    case 'skipped_for_time': return 'Not run: out of time in this run';
    case 'not_applicable': return `Not applicable: ${s.reason}`;
  }
}

const LEVEL_TEXT: Record<EvidenceLevel, string> = {
  exact_outcome: 'Exact outcome verified', upcoming_schedule: 'Upcoming schedule verified', official_source: 'Official source verified',
  historical_publication: 'Historical publication verified', schedule_mismatch: 'Schedule mismatch', cannot_tell: 'Cannot tell',
  unknown: 'Unknown', partial: 'Partial: the stored evidence is incomplete', before_close: 'Published before trading closes',
  indicator_mismatch: 'Indicator mismatch', reference_period_mismatch: 'Reference period mismatch',
};

/**
 * Pre-live audit 1.3: the source check's evidence, each state on its own line, so a historical example is never read as
 * a confirmed release. Null for a check stored before the states existed.
 */
export function sourceEvidenceLines(check: SourceCheck): { headline: string; states: string[] } | null {
  const e = check.evidence;
  if (!e) return null;
  const state = (label: string, ok: boolean) => `${label}: ${ok ? 'verified' : 'not verified'}`;
  return {
    headline: `${LEVEL_TEXT[e.level]} (read by the model; ${e.scheduled ? 'scheduled release' : 'unscheduled event'})`,
    states: [
      state('Official source', e.officialSource), state('Historical publication', e.historicalPublication),
      ...(e.scheduled ? [state('Upcoming schedule', e.upcomingSchedule)] : []), state('Exact outcome', e.exactOutcome),
    ],
  };
}

const usd = (v: number) => `$${v.toFixed(2)}`;

export function costText(c: ResearchCost | ResearchCostTally): string {
  if (!c.attempts) return 'No paid calls';
  const parts = [`${usd(c.billedUsd)} billed`];
  if (c.estimatedUsd > 0) parts.push(`${usd(c.estimatedUsd)} estimated`);
  if ((c.reservedUsd ?? 0) > 0) parts.push(`${usd(c.reservedUsd ?? 0)} reserved (not reconciled)`);
  if (c.unknownAttempts) parts.push(`${c.unknownAttempts} with unknown cost`);
  return `${c.attempts} call${c.attempts === 1 ? '' : 's'}: ${parts.join(', ')}`;
}

const STATE: Record<ResearchStatus, string> = {
  pending: 'Waiting for an enrich pass',
  claimed: 'Claimed by a pass',
  processing: 'Being researched',
  partially_completed: 'Partly researched',
  completed: 'Researched',
  deferred_budget: 'Waiting for budget',
  deferred_time: 'Waiting for time in a pass',
  retryable_failure: 'Retry due (failed step)',
  permanent_failure: 'Failed for good: needs the operator',
};
const STEP: Record<ResearchStep, string> = {
  counter_case: 'counter-case', baseline: 'baseline', debate: 'debate', source_check: 'source check', review: 'review',
};

export type ResearchView = { state: string; lines: string[]; cost: string };

/** A draft's Stage C research across enrich passes (evidence.research): its state, steps and cumulative cost. */
export function researchView(r: ResearchState | null | undefined, now: Date): ResearchView | null {
  if (!r) return null;
  const claims = r.claims ?? 0;
  const lines = [`Scan run ${r.scanRunId} · ${r.attempts} of ${MAX_ATTEMPTS} attempts · ${claims} lease${claims === 1 ? '' : 's'}`];
  if (r.completedSteps.length) lines.push(`Done: ${r.completedSteps.map((s) => STEP[s]).join(', ')}`);
  // The latest failure per step.
  const failed = new Map(r.failedSteps.map((f) => [f.step, f]));
  if (failed.size) lines.push(`Failed: ${[...failed.values()].map((f) => `${STEP[f.step]}${f.permanent ? ' for good' : ''} (${f.error})`).join(', ')}`);
  if (r.deferredSteps.length) lines.push(`Waiting: ${r.deferredSteps.map((d) => `${STEP[d.step]} (${d.reason})`).join(', ')}`);
  if (r.nextEligibleAt && Date.parse(r.nextEligibleAt) > Date.parse(r.updatedAt)) lines.push(`Next try from ${r.nextEligibleAt}`);
  const state = abandoned(r, now) ? 'Abandoned: every pass stopped before saving; needs the operator' : STATE[r.state];
  return { state, lines, cost: costText(r.cost) };
}

export type ShortlistComparison = { at: string; current: XIntent[]; shadow: XIntent[] };

/**
 * The most recent shadow run, both ways. Shadow: the drafts it enriched, in the shadow order. Current: the same number of
 * that run's drafts by heat, enriched or not (a run's drafts share created_at: they are inserted in one transaction).
 */
export function shortlistComparison(list: XIntent[]): ShortlistComparison | null {
  const enriched = list.filter((i) => i.evidence?.shadow);
  if (!enriched.length) return null;
  const at = enriched.map((i) => i.evidence!.shadow!.at).sort().at(-1)!;
  const shadow = enriched.filter((i) => i.evidence!.shadow!.at === at)
    .sort((a, b) => a.evidence!.shadow!.shadowRank - b.evidence!.shadow!.shadowRank);
  const batch = new Set(shadow.map((i) => i.createdAt));
  const current = list.filter((i) => batch.has(i.createdAt)).sort((a, b) => b.heat - a.heat).slice(0, shadow.length);
  return { at, current, shadow };
}
