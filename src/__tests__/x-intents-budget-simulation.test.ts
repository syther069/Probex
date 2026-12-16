import { describe, expect, it } from 'vitest';
import {
  baselineEstimate, COUNTER_CASE_ESTIMATE_USD, debateEstimateDefault, REVIEW_ESTIMATE_USD, scanEstimateDefault, SOURCE_CHECK_ESTIMATE_USD,
} from '@/lib/x-intents-budget';
import { MAX_ATTEMPTS, planSteps } from '@/lib/x-intents-research';
import { budgetConfig, operatingMode, runAllowance } from '@/lib/ai-usage';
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
    // Per call: up to 3 attempts on the main key (the third may end in a key problem, 401/402/403), then up to 3 on the
    // backup key; measured with a mocked fetch in xai-attempt-gate.test.ts. A failed step is retried in later passes
    // up to MAX_ATTEMPTS times.
    const httpAttemptsPerCall = 3 + 3;
    const worstHoldsPerStep = MAX_ATTEMPTS * httpAttemptsPerCall;
    expect(worstHoldsPerStep).toBe(18);
    // If every attempt of every step were billed in full (none normally is: a failed attempt usually bills nothing),
    // one candidate could cost 18 x $1.70 = $30.60, which is why X_INTENTS_MAX_COST_PER_CANDIDATE_USD, the cycle
    // cap X_INTENTS_MAX_COST_PER_RUN_USD and the daily call cap must be set before any paid run.
    expect(round(worstHoldsPerStep * perCandidate)).toBe(30.6);
  });

  describe('shadow week config, checked against the real allowance and mode', () => {
    const spent = (xIntentsDay: number) => ({ xIntentsDay, xIntentsMonth: xIntentsDay, globalDay: xIntentsDay, globalMonth: xIntentsDay, sinceBalance: 0 });
    const morning = new Date('2026-12-20T00:10:00Z');

    it('a $15 day with the default 4-hour interval leaves $2.50 a run: less than one 1-group cycle, so no research', () => {
      const c = budgetConfig({ X_INTENTS_DAILY_BUDGET_USD: '15', X_INTENTS_BUDGET_ENFORCE: 'true' });
      expect(round(runAllowance(c, spent(0), morning, 4) as number)).toBe(2.5);
      expect(runAllowance(c, spent(0), morning, 4)! < cycle(1, 1)).toBe(true);
    });

    it('one cycle a day ($30 day, $15 per run, 24-hour interval) fits 3 groups and 3 enriched candidates, in normal mode', () => {
      const env = {
        X_INTENTS_DAILY_BUDGET_USD: '30', X_INTENTS_MAX_COST_PER_RUN_USD: '15', X_INTENTS_MAX_COST_PER_CANDIDATE_USD: '2.60',
        X_INTENTS_BUDGET_ENFORCE: 'true',
      };
      const c = budgetConfig(env);
      expect(runAllowance(c, spent(0), morning, 24)).toBe(15);
      expect(cycle(3, 3)).toBeLessThanOrEqual(15);
      // The enrich pass plans after the scans have held their $6: still normal, so Stage C may run.
      expect(operatingMode(c, spent(3 * scan)).mode).toBe('normal');
      // Per candidate: all four steps plus a whole baseline fit $2.60.
      expect(perCandidate + baseline).toBeLessThanOrEqual(c.maxPerCandidateUsd as number);
    });
  });
});
