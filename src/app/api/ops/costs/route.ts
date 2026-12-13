import { NextResponse } from 'next/server';
import { budgetConfig, estimateFor, operatingMode, XAI_PRICING } from '@/lib/ai-usage';
import { recentCosts, spendSummary, usageLedgerReady, usageReport } from '@/lib/ai-usage-store';
import { authorizeOpsRequest } from '@/lib/ops-auth';
import { COUNTER_CASE_ESTIMATE_USD, scanEstimateDefault } from '@/lib/x-intents-budget';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * AI cost report for /ops/costs (Stage B). Each figure says where it comes from: billed (xAI's own cost), estimated
 * (published rates or a held estimate), configured (env settings) or unknown. Works before migration 017 (no spend).
 * Returns no key and no provider error text.
 */
export async function GET(request: Request) {
  const denied = authorizeOpsRequest(request);
  if (denied) return denied;
  const config = budgetConfig();
  const base = { config, pricing: XAI_PRICING, generatedAt: new Date().toISOString() };
  try {
    if (!(await usageLedgerReady())) {
      return NextResponse.json({
        ...base, ledger: 'missing', spend: null, mode: null, features: [], recent: [],
        estimates: { scanUsd: scanEstimateDefault(), counterCaseUsd: COUNTER_CASE_ESTIMATE_USD },
      });
    }
    const [spend, report, scanCosts, counterCosts] = await Promise.all([
      spendSummary(config.balanceUsd === null ? null : config.balanceAt), usageReport(),
      recentCosts('x-intents.scan'), recentCosts('x-intents.counter-case'),
    ]);
    return NextResponse.json({
      ...base, ledger: 'ready', spend, mode: operatingMode(config, spend), features: report.features, recent: report.recent,
      estimates: { scanUsd: estimateFor(scanEstimateDefault(), scanCosts), counterCaseUsd: estimateFor(COUNTER_CASE_ESTIMATE_USD, counterCosts) },
    });
  } catch {
    return NextResponse.json({ error: 'The cost report is unavailable right now.' }, { status: 503 });
  }
}
