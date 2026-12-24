import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  usageLedgerReady: vi.fn(async () => true),
  spendSummary: vi.fn(async () => ({ xIntentsDay: 1, xIntentsMonth: 4, globalDay: 1.5, globalMonth: 6, sinceBalance: 0 })),
  usageReport: vi.fn(async () => ({ features: [], recent: [] })),
  recentCosts: vi.fn(async () => [] as number[]),
}));
vi.mock('@/lib/ai-usage-store', () => h);

import { buildCostReport } from '@/lib/ai-cost-report';

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('XAI_API_KEY', 'xai-should-never-appear');
  h.usageLedgerReady.mockResolvedValue(true);
});

describe('buildCostReport', () => {
  it('works before migration 017: settings and prices, spend unknown', async () => {
    h.usageLedgerReady.mockResolvedValue(false);
    vi.stubEnv('X_INTENTS_DAILY_BUDGET_USD', '3');
    const body = await buildCostReport();
    expect(body).toMatchObject({ ledger: 'missing', spend: null, features: [], recent: [], config: { dailyUsd: 3, enforce: false } });
    expect(body.pricing.source).toMatch(/2026-12-12/);
    expect(h.usageReport).not.toHaveBeenCalled();
  });

  it('reports spend, the mode it gives, estimates and the ledger; never a key', async () => {
    vi.stubEnv('X_INTENTS_DAILY_BUDGET_USD', '10');
    const body = await buildCostReport();
    const text = JSON.stringify(body);
    expect(body).toMatchObject({ ledger: 'ready', spend: { xIntentsDay: 1 }, mode: { mode: 'normal', limiting: 'X Intents daily budget' },
      estimates: { scanUsd: 2, counterCaseUsd: 0.25 } });
    expect(text).not.toMatch(/xai-should-never-appear/);
  });
});
