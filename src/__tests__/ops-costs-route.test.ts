import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  usageLedgerReady: vi.fn(async () => true),
  spendSummary: vi.fn(async () => ({ xIntentsDay: 1, xIntentsMonth: 4, globalDay: 1.5, globalMonth: 6, sinceBalance: 0 })),
  usageReport: vi.fn(async () => ({ features: [], recent: [] })),
  recentCosts: vi.fn(async () => [] as number[]),
}));
vi.mock('@/lib/ai-usage-store', () => h);

import { GET } from '@/app/api/ops/costs/route';

const SECRET = 'ops-secret-0123456789';
const req = (auth = `Bearer ${SECRET}`) => new Request('http://localhost/api/ops/costs', { headers: { authorization: auth } });

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('OPS_ADMIN_SECRET', SECRET);
  vi.stubEnv('XAI_API_KEY', 'xai-should-never-appear');
  h.usageLedgerReady.mockResolvedValue(true);
});

describe('GET /api/ops/costs', () => {
  it('needs the operator secret', async () => {
    expect((await GET(req('Bearer wrong-secret-0123456'))).status).toBe(401);
    expect(h.usageReport).not.toHaveBeenCalled();
  });

  it('works before migration 017: settings and prices, spend unknown', async () => {
    h.usageLedgerReady.mockResolvedValue(false);
    vi.stubEnv('X_INTENTS_DAILY_BUDGET_USD', '3');
    const body = await (await GET(req())).json();
    expect(body).toMatchObject({ ledger: 'missing', spend: null, features: [], recent: [], config: { dailyUsd: 3, enforce: false } });
    expect(body.pricing.source).toMatch(/2026-12-12/);
    expect(h.usageReport).not.toHaveBeenCalled();
  });

  it('reports spend, the mode it gives, estimates and the ledger; never a key', async () => {
    vi.stubEnv('X_INTENTS_DAILY_BUDGET_USD', '10');
    const res = await GET(req());
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body).toMatchObject({ ledger: 'ready', spend: { xIntentsDay: 1 }, mode: { mode: 'normal', limiting: 'X Intents daily budget' },
      estimates: { scanUsd: 2, counterCaseUsd: 0.25 } });
    expect(text).not.toMatch(/xai-should-never-appear/);
  });
});
