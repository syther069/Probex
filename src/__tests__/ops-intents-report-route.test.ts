import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ loadReportInput: vi.fn() }));
vi.mock('@/lib/x-intents-report-store', () => h);

import { GET } from '@/app/api/ops/intents/report/route';

const SECRET = 'ops-secret-0123456789';
const req = (query = '', auth = `Bearer ${SECRET}`) =>
  new Request(`http://localhost/api/ops/intents/report${query}`, { headers: { authorization: auth } });
const EMPTY = { chainId: 5042002, testnet: true, windowDays: 30, generatedAt: '2026-12-14T00:00:00.000Z', intents: [], runs: [], markets: [], swaps: [], routerTrades: null, indexUpdatedAt: null, spend: null };

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('OPS_ADMIN_SECRET', SECRET);
  h.loadReportInput.mockReset();
  h.loadReportInput.mockImplementation(async (chainId: number, testnet: boolean, windowDays: number) => ({ ...EMPTY, chainId, testnet, windowDays }));
});

describe('GET /api/ops/intents/report', () => {
  it('needs the operator secret', async () => {
    expect((await GET(req('', 'Bearer wrong-secret-0123456'))).status).toBe(401);
    expect(h.loadReportInput).not.toHaveBeenCalled();
  });

  it('reports the last 30 days by default and accepts 7 or 90 only', async () => {
    expect((await (await GET(req())).json()).windowDays).toBe(30);
    expect((await (await GET(req('?days=7'))).json()).windowDays).toBe(7);
    expect((await (await GET(req('?days=90'))).json()).windowDays).toBe(90);
    expect((await (await GET(req('?days=100000'))).json()).windowDays).toBe(30);
  });

  it('returns the built report with what is not measured', async () => {
    const body = await (await GET(req())).json();
    expect(body.trading.router).toBe('not_indexed');
    expect(body.cost.status).toBe('ledger_missing');
    expect(body.notMeasured.length).toBeGreaterThan(0);
  });

  it('gives a plain 503 without database detail when a read fails', async () => {
    h.loadReportInput.mockRejectedValue(new Error('relation "secret_table" does not exist'));
    const res = await GET(req());
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain('secret_table');
  });
});
