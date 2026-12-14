/**
 * The X Intents job's budget hooks (Stage B, plan phase 15), backed by the usage ledger (migration 017). Usage is
 * recorded whenever the ledger exists. Limits apply only with X_INTENTS_BUDGET_ENFORCE=true; then a missing ledger or
 * no configured limit means no paid call, never unlimited.
 */
import { BASELINE_POSTS_PER_TOPIC } from '@/lib/x-intents-windows';
import {
  budgetConfig, estimateFor, modePolicy, operatingMode, runAllowance, XAI_PRICING, type BudgetConfig, type SpendSummary,
} from '@/lib/ai-usage';
import {
  markStaleReservations, recentCosts, release, reserve, spendSummary, usageLedgerReady, usageReporter, type ReserveLimits,
} from '@/lib/ai-usage-store';
import type { BudgetPlan, JobBudget } from '@/lib/x-intents-job';
import { MAX_TOPICS, samplePosts } from '@/lib/x-intents-scan';
import { shadowConfig } from '@/lib/x-intents-shadow';

type Env = Record<string, string | undefined>;

/** A scan asks for MAX_TOPICS topics of the configured post sample each, plus about $0.40 of tokens and web search. */
export function scanEstimateDefault(env: Env = process.env): number {
  return MAX_TOPICS * samplePosts(env) * XAI_PRICING.xPostPerItem + 0.4;
}
export const COUNTER_CASE_ESTIMATE_USD = 0.25;
/** Independent review (x-intents-review.ts): no search, tokens only. A guess (about 3k tokens in, 5k out with reasoning) until real bills. */
export const REVIEW_ESTIMATE_USD = 0.05;
/** Source check (x-intents-source-check.ts): web only, 1 or 2 searches at $0.005 plus tokens. A guess until real bills. */
export const SOURCE_CHECK_ESTIMATE_USD = 0.05;
/** Targeted recheck (x-intents-recheck.ts): one x-only search, up to ~20 posts at $0.005 plus tokens. A guess until real bills. */
export const RECHECK_ESTIMATE_USD = 0.15;
/** 7-day baseline sample (x-intents-baseline.ts): posts asked for at $0.005 each plus tokens. A guess until real bills. */
export function baselineEstimate(topics: number): number {
  return Math.max(0, topics) * BASELINE_POSTS_PER_TOPIC * 0.005 + 0.1;
}
/** Debate extraction (x-intents-debate.ts): the sampled posts plus about $0.10 of tokens. */
export function debateEstimateDefault(env: Env = process.env): number {
  return samplePosts(env) * XAI_PRICING.xPostPerItem + 0.1;
}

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
      let spend = NO_SPEND;
      let scanCosts: number[] = [];
      let counterCosts: number[] = [];
      let readError: string | null = null;
      if (ready) {
        // A failed read never stops a record-only run; when enforcing it means no paid call (below).
        try {
          await markStaleReservations().catch(() => 0);
          [spend, scanCosts, counterCosts] = await Promise.all([
            spendSummary(config.balanceUsd === null ? null : config.balanceAt), recentCosts('x-intents.scan'), recentCosts('x-intents.counter-case'),
          ]);
        } catch (error) {
          readError = error instanceof Error ? error.message : String(error);
          spend = NO_SPEND;
          scanCosts = [];
          counterCosts = [];
        }
      }
      const scanEstimateUsd = estimateFor(scanEstimateDefault(env), scanCosts);
      const counterEstimateUsd = estimateFor(COUNTER_CASE_ESTIMATE_USD, counterCosts);
      const decided = !ready
        ? { mode: 'unconfigured' as const, remaining: null, limiting: 'usage ledger (migration 017) is not applied' }
        : readError !== null
          ? { mode: 'unconfigured' as const, remaining: null, limiting: `usage ledger could not be read: ${readError.slice(0, 120)}` }
          : operatingMode(config, spend);
      const notes: string[] = [];
      let policy = modePolicy(decided.mode);
      if (config.maxPerCandidateUsd !== null && counterEstimateUsd > config.maxPerCandidateUsd) {
        policy = { ...policy, maxCounterCases: 0 };
        notes.push(`no counter-case: one costs about $${counterEstimateUsd.toFixed(2)}, over the $${config.maxPerCandidateUsd.toFixed(2)} per-candidate cap`);
      }
      return {
        enforce: config.enforce, mode: decided.mode, limiting: decided.limiting, remaining: decided.remaining,
        allowanceUsd: runAllowance(config, spend, now, intervalHours), policy, scanEstimateUsd, counterEstimateUsd, notes,
        // Stage C calls (X_INTENTS_SHADOW_ENRICH, X_INTENTS_RECHECK): guesses until real bills; one baseline call per group.
        estimates: {
          'x-intents.debate': debateEstimateDefault(env), 'x-intents.source-check': SOURCE_CHECK_ESTIMATE_USD,
          'x-intents.review': REVIEW_ESTIMATE_USD, 'x-intents.recheck': RECHECK_ESTIMATE_USD,
          'x-intents.baseline': baselineEstimate(shadowConfig(env).shortlist),
        },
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
