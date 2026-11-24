import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const q = vi.hoisted(() => ({
  getCandidate: vi.fn(), approvedToPublish: vi.fn(), markFailed: vi.fn(), markPublished: vi.fn(),
  listCandidates: vi.fn(), decideCandidate: vi.fn(), retryFailed: vi.fn(), queueCandidates: vi.fn(), expireStale: vi.fn(),
}));
const chain = vi.hoisted(() => ({ createPublicClient: vi.fn(), createWalletClient: vi.fn() }));
const live = vi.hoisted(() => ({ getLiveMarketIntelligence: vi.fn() }));

vi.mock('@/lib/db', () => ({ getSql: () => { throw new Error('database must not be reached directly'); } }));
vi.mock('@/lib/markets/promotion-queue', async (orig) => ({ ...(await orig<object>()), ...q }));
vi.mock('@/lib/markets/liveMarketAggregator', () => live);
vi.mock('@/lib/contracts-v2', async (orig) => ({
  ...(await orig<object>()), ARCSIGNAL_V2_ENABLED: true, ARCSIGNAL_V2_FACTORY_ADDRESS: '0x46f34037823fF79a7dcA49E0C219eb95a4d9A6B2',
}));
vi.mock('viem', async (orig) => ({ ...(await orig<object>()), ...chain }));

const READ = 'read-only-secret-123';
const SIGN = 'signing-secret-456';
const OPS = 'ops-admin-secret-0123456789';
const req = (url: string, secret?: string, body?: unknown) => new Request(`http://localhost${url}`, {
  method: 'POST',
  headers: { ...(secret ? { authorization: `Bearer ${secret}` } : {}), 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', READ);
  vi.stubEnv('CRON_SIGNING_SECRET', SIGN);
  vi.stubEnv('ENABLE_LIVE_MARKET_PROMOTION', 'true');
  vi.stubEnv('RESOLVER_PRIVATE_KEY', `0x${'1'.repeat(64)}`);
  vi.stubEnv('OPS_ADMIN_SECRET', OPS);
  for (const f of [...Object.values(q), ...Object.values(chain), ...Object.values(live)]) f.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe('promote-live-markets publishes approved candidates only', () => {
  it('refuses ?id= for a candidate that is not approved, before any chain client is built', async () => {
    q.getCandidate.mockResolvedValue({ id: 'c1', status: 'queued' });
    const { POST } = await import('@/app/api/cron/promote-live-markets/route');
    // A module may build a read-only client at import time; only what the request itself does counts here.
    chain.createPublicClient.mockClear();
    chain.createWalletClient.mockClear();
    const res = await POST(req('/api/cron/promote-live-markets?id=c1', SIGN));
    expect(res.status).toBe(409);
    expect(chain.createWalletClient).not.toHaveBeenCalled();
    expect(chain.createPublicClient).not.toHaveBeenCalled();
  });

  it('does nothing on chain when no candidate is approved', async () => {
    q.approvedToPublish.mockResolvedValue([]);
    const { POST } = await import('@/app/api/cron/promote-live-markets/route');
    const body = await (await POST(req('/api/cron/promote-live-markets', SIGN))).json();
    expect(body).toMatchObject({ promoted: false, attempted: 0 });
    expect(chain.createWalletClient).not.toHaveBeenCalled();
    expect(live.getLiveMarketIntelligence).not.toHaveBeenCalled();
  });
});

describe('ops promotion routes (OPS_ADMIN_SECRET)', () => {
  it('503 without a configured secret, 401 with a wrong one', async () => {
    const { GET } = await import('@/app/api/ops/promotions/route');
    vi.stubEnv('OPS_ADMIN_SECRET', '');
    expect((await GET(req('/api/ops/promotions', OPS))).status).toBe(503);
    vi.stubEnv('OPS_ADMIN_SECRET', OPS);
    expect((await GET(req('/api/ops/promotions', 'wrong-secret-xxxxxxxx'))).status).toBe(401);
    q.listCandidates.mockResolvedValue([]);
    expect((await GET(req('/api/ops/promotions', OPS))).status).toBe(200);
  });

  it('decisions: validates input, passes the match confirmation, 409 when already decided or blocked', async () => {
    const { POST } = await import('@/app/api/ops/promotions/[id]/route');
    const ctx = { params: Promise.resolve({ id: 'c1' }) };
    expect((await POST(req('/x', OPS, { decision: 'maybe' }), ctx)).status).toBe(400);
    q.decideCandidate.mockResolvedValueOnce(true);
    expect((await POST(req('/x', OPS, { decision: 'approved', confirmMatch: true }), ctx)).status).toBe(200);
    expect(q.decideCandidate).toHaveBeenCalledWith('c1', 'approved', { confirmMatch: true });
    q.decideCandidate.mockResolvedValueOnce(false);
    expect((await POST(req('/x', OPS, { decision: 'rejected' }), ctx)).status).toBe(409);
    q.retryFailed.mockResolvedValueOnce(true);
    expect((await POST(req('/x', OPS, { decision: 'retry' }), ctx)).status).toBe(200);
    expect((await POST(req('/x', 'wrong-secret-xxxxxxxx', { decision: 'approved' }), ctx)).status).toBe(401);
  });
});

describe('promotion-queue cron (read-only secret; DB writes, never signs)', () => {
  it('accepts CRON_SECRET only, and is off unless ENABLE_PROMOTION_QUEUE=true', async () => {
    const { POST } = await import('@/app/api/cron/promotion-queue/route');
    expect((await POST(req('/api/cron/promotion-queue', SIGN))).status).toBe(401);
    const off = await (await POST(req('/api/cron/promotion-queue', READ))).json();
    expect(off).toMatchObject({ skipped: true });
    expect(q.queueCandidates).not.toHaveBeenCalled();
  });

  it('queues candidates from the live markets and expires stale ones', async () => {
    vi.stubEnv('ENABLE_PROMOTION_QUEUE', 'true');
    live.getLiveMarketIntelligence.mockResolvedValue({ markets: [{ id: 'kalshi:x' }], statuses: [] });
    q.queueCandidates.mockResolvedValue(1);
    q.expireStale.mockResolvedValue(2);
    const { POST } = await import('@/app/api/cron/promotion-queue/route');
    const body = await (await POST(req('/api/cron/promotion-queue', READ))).json();
    expect(body).toMatchObject({ queued: 1, expired: 2 });
    expect(chain.createWalletClient).not.toHaveBeenCalled();
  });
});
