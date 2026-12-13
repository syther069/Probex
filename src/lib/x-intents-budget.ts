/**
 * The X Intents job's budget hooks (Stage B, plan phase 15), backed by the usage ledger (migration 017). Usage is
 * recorded whenever the ledger exists. Limits apply only with X_INTENTS_BUDGET_ENFORCE=true; then a missing ledger or
 * no configured limit means no paid call, never unlimited.
 */
import {
  budgetConfig, estimateFor, modePolicy, operatingMode, runAllowance, XAI_PRICING, type BudgetConfig, type SpendSummary,
} from '@/lib/ai-usage';
import {
  markStaleReservations, recentCosts, release, reserve, spendSummary, usageLedgerReady, usageReporter, type ReserveLimits,
} from '@/lib/ai-usage-store';
import type { BudgetPlan, JobBudget } from '@/lib/x-intents-job';
import { MAX_TOPICS, samplePosts } from '@/lib/x-intents-scan';

type Env = Record<string, string | undefined>;

/** A scan asks for MAX_TOPICS topics of the configured post sample each, plus about $0.40 of tokens and web search. */
export function scanEstimateDefault(env: Env = process.env): number {
  return MAX_TOPICS * samplePosts(env) * XAI_PRICING.xPostPerItem + 0.4;
}
export const COUNTER_CASE_ESTIMATE_USD = 0.25;

const NO_SPEND: SpendSummary = { xIntentsDay: 0, xIntentsMonth: 0, globalDay: 0, globalMonth: 0, sinceBalance: 0 };

function limitsOf(c: BudgetConfig): ReserveLimits {
  const share = 1 - c.reservePercent / 100;
  const scaled = (v: number | null) => (v === null ? null : v * share);
  return {
    xIntentsDaily: c.dailyUsd, xIntentsMonthly: c.monthlyUsd, globalDaily: scaled(c.globalDailyUsd), globalMonthly: scaled(c.globalMonthlyUsd),
    balance: scaled(c.balanceUsd), balanceAt: c.balanceUsd === null ? null : c.balanceAt,
  };
}

export function xIntentsBudget(chainId: number, env: Env = process.env): JobBudget {
  const config = budgetConfig(env);
  return {
    async plan(intervalHours: number, now: Date): Promise<BudgetPlan> {
      const ready = await usageLedgerReady();
      if (ready) await markStaleReservations().catch(() => 0);
      const spend = ready ? await spendSummary(config.balanceUsd === null ? null : config.balanceAt) : NO_SPEND;
      const [scanCosts, counterCosts] = ready
        ? await Promise.all([recentCosts('x-intents.scan'), recentCosts('x-intents.counter-case')])
        : [[], []];
      const scanEstimateUsd = estimateFor(scanEstimateDefault(env), scanCosts);
      const counterEstimateUsd = estimateFor(COUNTER_CASE_ESTIMATE_USD, counterCosts);
      const decided = ready
        ? operatingMode(config, spend)
        : { mode: 'unconfigured' as const, remaining: null, limiting: 'usage ledger (migration 017) is not applied' };
      const notes: string[] = [];
      let policy = modePolicy(decided.mode);
      if (config.maxPerCandidateUsd !== null && counterEstimateUsd > config.maxPerCandidateUsd) {
        policy = { ...policy, maxCounterCases: 0 };
        notes.push(`no counter-case: one costs about $${counterEstimateUsd.toFixed(2)}, over the $${config.maxPerCandidateUsd.toFixed(2)} per-candidate cap`);
      }
      return {
        enforce: config.enforce, mode: decided.mode, limiting: decided.limiting, remaining: decided.remaining,
        allowanceUsd: runAllowance(config, spend, now, intervalHours), policy, scanEstimateUsd, counterEstimateUsd, notes,
      };
    },
    async reserve(feature, estimateUsd, runId) {
      const r = await reserve({ feature, estimateUsd, chainId, runId, limits: limitsOf(config) });
      return r.ok ? r.id : null;
    },
    release: (holdId) => release(holdId),
    reporter: (feature, call) => usageReporter(feature, { chainId, runId: call.runId, reservationId: call.holdId, estimateUsd: call.estimateUsd }),
  };
}
