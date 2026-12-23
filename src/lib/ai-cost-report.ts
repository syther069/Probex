import { budgetConfig, estimateFor, operatingMode, XAI_PRICING, type BudgetConfig, type SpendSummary } from '@/lib/ai-usage';
import { recentCosts, spendSummary, usageLedgerReady, usageReport, type FeatureUsage, type RecentAttempt } from '@/lib/ai-usage-store';
import { COUNTER_CASE_ESTIMATE_USD, scanEstimateDefault } from '@/lib/x-intents-budget';

export type CostReportData = {
  ledger: 'ready' | 'missing';
  config: BudgetConfig;
  spend: SpendSummary | null;
  mode: { mode: string; remaining: number | null; limiting: string | null } | null;
  features: FeatureUsage[];
  recent: RecentAttempt[];
  estimates: { scanUsd: number; counterCaseUsd: number };
  pricing: typeof XAI_PRICING;
  generatedAt: string;
};

/**
 * AI cost report for the owner console. Each figure says where it comes from: billed (xAI's own cost), estimated
 * (published rates or a held estimate), configured (env settings) or unknown. Works before migration 017 (no spend).
 * Holds no key and no provider error text.
 */
export async function buildCostReport(): Promise<CostReportData> {
  const config = budgetConfig();
  const base = { config, pricing: XAI_PRICING, generatedAt: new Date().toISOString() };
  if (!(await usageLedgerReady())) {
    return {
      ...base, ledger: 'missing', spend: null, mode: null, features: [], recent: [],
      estimates: { scanUsd: scanEstimateDefault(), counterCaseUsd: COUNTER_CASE_ESTIMATE_USD },
    };
  }
  const [spend, report, scanCosts, counterCosts] = await Promise.all([
    spendSummary(config.balanceUsd === null ? null : config.balanceAt), usageReport(),
    recentCosts('x-intents.scan'), recentCosts('x-intents.counter-case'),
  ]);
  return {
    ...base, ledger: 'ready', spend, mode: operatingMode(config, spend), features: report.features, recent: report.recent,
    estimates: { scanUsd: estimateFor(scanEstimateDefault(), scanCosts), counterCaseUsd: estimateFor(COUNTER_CASE_ESTIMATE_USD, counterCosts) },
  };
}
