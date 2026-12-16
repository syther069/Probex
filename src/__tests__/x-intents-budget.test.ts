import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
  usageLedgerReady: vi.fn(async () => true),
  markStaleReservations: vi.fn(async () => 0),
  spendSummary: vi.fn(async () => ({ xIntentsDay: 0, xIntentsMonth: 0, globalDay: 0, globalMonth: 0, sinceBalance: 0 })),
  recentCosts: vi.fn(async () => [] as number[]),
  reserve: vi.fn(async () => ({ ok: true as const, id: 'h1' })),
  release: vi.fn(async () => undefined),
  usageReporter: vi.fn(() => () => undefined),
}));
vi.mock('@/lib/ai-usage-store', () => store);

import { scanEstimateDefault, xIntentsBudget } from '@/lib/x-intents-budget';

const NOW = new Date('2026-12-13T12:00:00Z');
beforeEach(() => { vi.clearAllMocks(); store.usageLedgerReady.mockResolvedValue(true); store.recentCosts.mockResolvedValue([]); });

describe('scanEstimateDefault', () => {
  it('prices the posts a scan asks for (8 topics x the sample) plus a token margin', () => {
    expect(scanEstimateDefault({})).toBeCloseTo(8 * 40 * 0.005 + 0.4, 6);
    expect(scanEstimateDefault({ X_INTENTS_SAMPLE_POSTS: '100' })).toBeCloseTo(8 * 100 * 0.005 + 0.4, 6);
  });
});

describe('xIntentsBudget.plan', () => {
  it('records only, and never blocks, when enforcement is off', async () => {
    const p = await xIntentsBudget(5042002, {}).plan(4, NOW);
    expect(p).toMatchObject({ enforce: false, mode: 'unconfigured', scanEstimateUsd: 2, counterEstimateUsd: 0.25 });
    expect(p.policy.paidAllowed).toBe(false); // the job ignores the policy when not enforcing
  });

  it('enforcing with no budget set is unconfigured (never unlimited)', async () => {
    const p = await xIntentsBudget(5042002, { X_INTENTS_BUDGET_ENFORCE: 'true' }).plan(4, NOW);
    expect(p).toMatchObject({ enforce: true, mode: 'unconfigured', limiting: null });
  });

  it('enforcing without the ledger (migration 017) allows no paid call', async () => {
    store.usageLedgerReady.mockResolvedValue(false);
    const p = await xIntentsBudget(5042002, { X_INTENTS_BUDGET_ENFORCE: 'true', X_INTENTS_DAILY_BUDGET_USD: '10' }).plan(4, NOW);
    expect(p).toMatchObject({ mode: 'unconfigured', limiting: 'usage ledger (migration 017) is not applied' });
    expect(store.spendSummary).not.toHaveBeenCalled();
  });

  it('reads spend, closes stale holds, and sets the mode, allowance and estimates', async () => {
    store.spendSummary.mockResolvedValue({ xIntentsDay: 4, xIntentsMonth: 4, globalDay: 4, globalMonth: 4, sinceBalance: 0 });
    store.recentCosts.mockImplementation((async (feature: string) => (feature === 'x-intents.scan' ? [3, 3, 3, 3, 3] : [])) as never);
    const p = await xIntentsBudget(5042002, { X_INTENTS_BUDGET_ENFORCE: 'true', X_INTENTS_DAILY_BUDGET_USD: '10' }).plan(4, NOW);
    expect(store.markStaleReservations).toHaveBeenCalled();
    expect(p).toMatchObject({ enforce: true, mode: 'normal', limiting: 'X Intents daily budget', scanEstimateUsd: 3, counterEstimateUsd: 0.25 });
    expect(p.allowanceUsd).toBeCloseTo(6 / 3, 6); // $6 left, 12 h left at 4 h a run = 3 runs
  });

  it('a failed ledger read never stops a record-only run, and stops paid calls when enforcing', async () => {
    store.spendSummary.mockRejectedValueOnce(new Error('timeout'));
    const off = await xIntentsBudget(5042002, { X_INTENTS_DAILY_BUDGET_USD: '10' }).plan(4, NOW);
    expect(off).toMatchObject({ enforce: false, scanEstimateUsd: 2, counterEstimateUsd: 0.25 });
    store.recentCosts.mockRejectedValueOnce(new Error('timeout'));
    const on = await xIntentsBudget(5042002, { X_INTENTS_BUDGET_ENFORCE: 'true', X_INTENTS_DAILY_BUDGET_USD: '10' }).plan(4, NOW);
    expect(on).toMatchObject({ enforce: true, mode: 'unconfigured', limiting: 'usage ledger could not be read: timeout' });
    expect(on.policy.paidAllowed).toBe(false);
  });

  it('holds Stage C calls at no less than the live bills of 2026-12-15', async () => {
    // Billed: debate $0.81 and $1.20 (40 posts), baseline $0.68 (2 topics), source check $0.09.
    const p = await xIntentsBudget(5042002, { X_INTENTS_SHADOW_SHORTLIST: '2' }).plan(4, NOW);
    expect(p.estimates?.['x-intents.debate']).toBeGreaterThanOrEqual(1.2);
    expect(p.estimates?.['x-intents.baseline']).toBeGreaterThanOrEqual(0.68);
    expect(p.estimates?.['x-intents.source-check']).toBeGreaterThanOrEqual(0.09);
  });

  it('raises a Stage C hold to the 90th percentile of its recent bills once 5 exist', async () => {
    store.recentCosts.mockImplementation((async (feature: string) => (feature === 'x-intents.debate' ? [2, 2, 2, 2, 2.5] : [])) as never);
    const p = await xIntentsBudget(5042002, {}).plan(4, NOW);
    expect(p.estimates?.['x-intents.debate']).toBe(2.5);
    for (const f of ['x-intents.baseline', 'x-intents.source-check', 'x-intents.review', 'x-intents.recheck'] as const) {
      expect(store.recentCosts).toHaveBeenCalledWith(f);
    }
  });

  it('writes no counter-case when one costs more than the per-candidate cap', async () => {
    const p = await xIntentsBudget(5042002, {
      X_INTENTS_BUDGET_ENFORCE: 'true', X_INTENTS_DAILY_BUDGET_USD: '10', X_INTENTS_MAX_COST_PER_CANDIDATE_USD: '0.1',
    }).plan(4, NOW);
    expect(p.policy.maxCounterCases).toBe(0);
    expect(p.notes.join(' ')).toMatch(/counter-case.*per-candidate/);
  });
});

describe('xIntentsBudget holds', () => {
  it('reserves against every configured limit, the shared ones less the reserve', async () => {
    const b = xIntentsBudget(5042002, {
      X_INTENTS_BUDGET_ENFORCE: 'true', X_INTENTS_DAILY_BUDGET_USD: '3', X_INTENTS_MONTHLY_BUDGET_USD: '50',
      AI_DAILY_BUDGET_USD: '10', XAI_CREDIT_BALANCE_USD: '20', XAI_CREDIT_BALANCE_AT: '2026-12-01', X_INTENTS_CREDIT_RESERVE_PERCENT: '20',
    });
    expect(await b.reserve('x-intents.scan', 2, 'run-1')).toBe('h1');
    expect(store.reserve).toHaveBeenCalledWith({
      feature: 'x-intents.scan', estimateUsd: 2, chainId: 5042002, runId: 'run-1',
      limits: { xIntentsDaily: 3, xIntentsMonthly: 50, globalDaily: 8, globalMonthly: null, balance: 16, balanceAt: '2026-12-01T00:00:00.000Z', runCapUsd: null },
    });
    store.reserve.mockResolvedValueOnce({ ok: false, reason: 'no' } as never);
    expect(await b.reserve('x-intents.scan', 2, 'run-1')).toBeNull();
  });

  it('gives each call a reporter tagged with its run, hold and estimate', () => {
    xIntentsBudget(5042002, {}).reporter('x-intents.counter-case', { runId: 'run-1', holdId: 'h1', estimateUsd: 0.25 });
    expect(store.usageReporter).toHaveBeenCalledWith('x-intents.counter-case', { chainId: 5042002, runId: 'run-1', reservationId: 'h1', estimateUsd: 0.25 });
  });
});
