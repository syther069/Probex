import { describe, expect, it } from 'vitest';
import {
  baselineEstimate, COUNTER_CASE_ESTIMATE_USD, debateEstimateDefault, REVIEW_ESTIMATE_USD, scanEstimateDefault, SOURCE_CHECK_ESTIMATE_USD,
} from '@/lib/x-intents-budget';
import { MAX_ATTEMPTS, planSteps } from '@/lib/x-intents-research';
import { shadowConfig } from '@/lib/x-intents-shadow';

/**
 * Offline budget simulation (independent audit, phase 12). No request is made: it uses the job's own default estimates
 * (the hold for each call before the ledger has 5 bills to learn from) and its step planner, with the default env (40
 * sampled posts, shortlist 3). Figures are what one cycle may hold, not a bill. The scan is one call per group
 * scanned; each enriched candidate runs counter-case, source check, debate and review; the 7-day baseline is one call
 * per group that has enriched candidates.
 */
const env = {};
const round = (v: number) => Math.round(v * 100) / 100;
const scan = scanEstimateDefault(env);
const perCandidate = COUNTER_CASE_ESTIMATE_USD + SOURCE_CHECK_ESTIMATE_USD + debateEstimateDefault(env) + REVIEW_ESTIMATE_USD;
const baseline = baselineEstimate(shadowConfig(env).shortlist);

function cycle(groupsScanned: number, enriched: number) {
  // Worst case for baselines: the enriched candidates sit in as many groups as possible.
  const baselineCalls = Math.min(enriched, groupsScanned);
  return round(groupsScanned * scan + enriched * perCandidate + baselineCalls * baseline);
}

describe('offline budget simulation', () => {
  it('uses these default estimates', () => {
    expect(round(scan)).toBe(2);
    expect(round(debateEstimateDefault(env))).toBe(1.3);
    expect(round(perCandidate)).toBe(1.7);
    expect(round(baseline)).toBe(0.9);
  });

  it('one cycle: 1 or 3 groups scanned, 1 to 3 candidates enriched', () => {
    const table = [1, 3].map((g) => ({ groups: g, enriched1: cycle(g, 1), enriched2: cycle(g, 2), enriched3: cycle(g, 3) }));
    expect(table).toEqual([
      { groups: 1, enriched1: 4.6, enriched2: 6.3, enriched3: 8 },
      { groups: 3, enriched1: 8.6, enriched2: 11.2, enriched3: 13.8 },
    ]);
  });

  it('a per-candidate cap keeps the cheap steps and defers the debate, never the other way round', () => {
    const steps = [
      { step: 'counter_case' as const, estimateUsd: COUNTER_CASE_ESTIMATE_USD },
      { step: 'source_check' as const, estimateUsd: SOURCE_CHECK_ESTIMATE_USD },
      { step: 'debate' as const, estimateUsd: debateEstimateDefault(env) },
      { step: 'review' as const, estimateUsd: REVIEW_ESTIMATE_USD },
      { step: 'baseline' as const, estimateUsd: baseline / 3 },
    ];
    expect(planSteps(steps, 1).run).toEqual(['counter_case', 'source_check', 'review', 'baseline']);
    expect(planSteps(steps, 1).deferred.map((d) => d.step)).toEqual(['debate']);
    expect(planSteps(steps, 2).run).toEqual(['counter_case', 'source_check', 'debate', 'review', 'baseline']);
    expect(planSteps(steps, 0.2).run).toEqual(['source_check', 'review']);
  });

  it('retries and the backup key: each HTTP attempt takes its own hold, so the worst case is bounded by the caps', () => {
    // Per call: 3 attempts on the main key for 429/5xx/network errors; a key problem (401/402/403) is one attempt and
    // then up to 3 on the backup key. A failed step is retried in later passes up to MAX_ATTEMPTS times.
    const httpAttemptsPerCall = 1 + 3;
    const worstHoldsPerStep = MAX_ATTEMPTS * httpAttemptsPerCall;
    expect(worstHoldsPerStep).toBe(12);
    // If every attempt of every step were billed in full (none normally is: a failed attempt usually bills nothing),
    // one candidate could cost 12 x $1.70 = $20.40, which is why X_INTENTS_MAX_COST_PER_CANDIDATE_USD, the cycle
    // cap X_INTENTS_MAX_COST_PER_RUN_USD and the daily call cap must be set before any paid run.
    expect(round(worstHoldsPerStep * perCandidate)).toBe(20.4);
  });
});
