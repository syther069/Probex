import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const q = vi.hoisted(() => ({
  getCandidate: vi.fn(), approvedToPublish: vi.fn(), markFailed: vi.fn(), markPublished: vi.fn(),
  listCandidates: vi.fn(), decideCandidate: vi.fn(), retryFailed: vi.fn(), queueCandidates: vi.fn(), expireStale: vi.fn(),
  claimForPublish: vi.fn(), releaseClaim: vi.fn(),
}));
const settle = vi.hoisted(() => ({ markExternalSettlementFailure: vi.fn(), upsertExternalSettlementPromotion: vi.fn() }));
const index = vi.hoisted(() => ({ upsertGeneratedMarketIndex: vi.fn() }));
const chain = vi.hoisted(() => ({ createPublicClient: vi.fn(), createWalletClient: vi.fn() }));
const live = vi.hoisted(() => ({ getLiveMarketIntelligence: vi.fn(), fetchVenueMarket: vi.fn() }));

vi.mock('@/lib/db', () => ({ getSql: () => { throw new Error('database must not be reached directly'); } }));
vi.mock('@/lib/markets/promotion-queue', async (orig) => ({ ...(await orig<object>()), ...q }));
vi.mock('@/lib/markets/liveMarketAggregator', () => live);
vi.mock('@/lib/markets/externalSettlement', async (orig) => ({ ...(await orig<object>()), ...settle }));
vi.mock('@/lib/indexed-markets', async (orig) => ({ ...(await orig<object>()), ...index }));
vi.mock('@/lib/contracts-v2', async (orig) => ({
  ...(await orig<object>()), ARCSIGNAL_V2_ENABLED: true, ARCSIGNAL_V2_FACTORY_ADDRESS: '0x46f34037823fF79a7dcA49E0C219eb95a4d9A6B2',
}));
vi.mock('viem', async (orig) => ({ ...(await orig<object>()), ...chain }));

const TESTNET_CHAIN = async () => 5042002; // Arc Testnet: getSigner checks the RPC chain
const READ = 'read-only-secret-123';
const SIGN = 'signing-secret-456';
// Cron routes need ?network= (mainnet plan PR 6); the live site is a testnet build.
const withNetwork = (url: string) => `${url}${url.includes('?') ? '&' : '?'}network=testnet`;
const req = (url: string, secret?: string, body?: unknown) => new Request(`http://localhost${withNetwork(url)}`, {
  method: 'POST',
  headers: { ...(secret ? { authorization: `Bearer ${secret}` } : {}), 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', READ);
  vi.stubEnv('CRON_SIGNING_SECRET', SIGN);
  vi.stubEnv('ENABLE_LIVE_MARKET_PROMOTION', 'true');
  vi.stubEnv('RESOLVER_PRIVATE_KEY', `0x${'1'.repeat(64)}`);
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  for (const f of [...Object.values(q), ...Object.values(chain), ...Object.values(live), ...Object.values(settle), ...Object.values(index)]) f.mockReset();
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

describe('owner console promotion actions', () => {
  const row = {
    id: 'c1', status: 'queued', question: 'Will X happen?', sourceUrl: 'https://kalshi.com/markets/kx', closeTime: '2027-01-20T00:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z', quality: { checks: [], blocked: false }, resolutionSource: null, otherVenues: [], lastError: null,
  };
  const act = async (kind: string, input: Record<string, unknown>) => {
    const { QUEUE_HANDLERS } = await import('@/lib/admin/queue-actions');
    const { payload } = await QUEUE_HANDLERS[kind].prepare('testnet', { id: 'c1', ...input });
    return QUEUE_HANDLERS[kind].run('testnet', payload, async () => {});
  };

  it('approves only the version the owner saw, passing the match confirmation', async () => {
    q.getCandidate.mockResolvedValue(row);
    q.decideCandidate.mockResolvedValue(true);
    await expect(act('promotion.approve', { seenUpdatedAt: row.updatedAt, confirmMatch: true })).resolves.toMatchObject({ status: 'done' });
    expect(q.decideCandidate).toHaveBeenCalledWith('c1', 'approved', { confirmMatch: true, seenUpdatedAt: row.updatedAt });
    for (const seenUpdatedAt of [undefined, null, '2026-12-20T09:00:00.000Z']) {
      await expect(act('promotion.approve', { seenUpdatedAt })).rejects.toThrow(/changed since you loaded it/);
    }
    expect(q.decideCandidate).toHaveBeenCalledTimes(1);
  });

  it('survives the queue refresh during the wait, but not a change to the terms or the matched venues', async () => {
    const { QUEUE_HANDLERS } = await import('@/lib/admin/queue-actions');
    const { prepare, run } = QUEUE_HANDLERS['promotion.approve'];
    q.getCandidate.mockResolvedValue(row);
    q.decideCandidate.mockResolvedValue(true);
    const { payload } = await prepare('testnet', { id: 'c1', seenUpdatedAt: row.updatedAt });
    const refreshed = { ...row, updatedAt: '2026-12-20T10:05:00.000Z', venuePrice: 0.6 };
    q.getCandidate.mockResolvedValue(refreshed);
    await expect(run('testnet', payload, async () => {})).resolves.toMatchObject({ status: 'done' });
    expect(q.decideCandidate).toHaveBeenLastCalledWith('c1', 'approved', { confirmMatch: false, seenUpdatedAt: refreshed.updatedAt });
    for (const change of [{ question: 'Will Y happen?' }, { closeTime: '2027-02-01T00:00:00.000Z' }, { otherVenues: [{ source: 'polymarket', price: 0.4, url: 'https://polymarket.com/x', liveMarketId: 'polymarket:1' }] }]) {
      q.getCandidate.mockResolvedValue({ ...refreshed, ...change });
      await expect(run('testnet', payload, async () => {})).rejects.toThrow(/changed since you confirmed/);
    }
    expect(q.decideCandidate).toHaveBeenCalledTimes(1);
  });

  it('refuses a blocked or decided candidate, and one the store no longer accepts', async () => {
    q.getCandidate.mockResolvedValue({ ...row, quality: { checks: [], blocked: true } });
    await expect(act('promotion.approve', { seenUpdatedAt: row.updatedAt })).rejects.toThrow(/quality check/);
    q.getCandidate.mockResolvedValue({ ...row, status: 'approved' });
    await expect(act('promotion.reject', {})).rejects.toThrow(/already decided/);
    q.getCandidate.mockResolvedValue(row);
    q.decideCandidate.mockResolvedValue(false);
    await expect(act('promotion.approve', { seenUpdatedAt: row.updatedAt })).rejects.toThrow(/closing within 24 hours/);
  });

  it('retries only a failed candidate', async () => {
    q.getCandidate.mockResolvedValue({ ...row, status: 'failed' });
    q.retryFailed.mockResolvedValue(true);
    await expect(act('promotion.retry', {})).resolves.toMatchObject({ status: 'done' });
    q.getCandidate.mockResolvedValue(row);
    await expect(act('promotion.retry', {})).rejects.toThrow(/not failed/);
  });

  it('refresh queues candidates from the live markets, expires stale ones and sends nothing', async () => {
    live.getLiveMarketIntelligence.mockResolvedValue({ markets: [{ id: 'kalshi:x' }] });
    q.queueCandidates.mockResolvedValue(1);
    q.expireStale.mockResolvedValue(2);
    await expect(act('promotion.refresh', {})).resolves.toMatchObject({ message: 'Queued or refreshed 1 candidate(s); 2 expired.' });
    expect(chain.createWalletClient).not.toHaveBeenCalled();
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

describe('publishing safety (final review C1, I2)', () => {
  const NOW = Date.now();
  const venueMarket = {
    id: 'kalshi:KX-1', source: 'kalshi', category: 'politics', title: 'Q', question: 'Will X happen?', outcomes: ['YES', 'NO'],
    marketProbability: 0.4, volume: 5000, liquidity: 2000, endDate: new Date(NOW + 30 * 86_400_000).toISOString(),
    resolutionSource: 'Official https://example.gov', sourceUrl: 'https://kalshi.com/markets/kx', externalMarketId: 'KX-1',
  };
  const candidate = {
    id: 'c1', liveMarketId: 'kalshi:KX-1', source: 'kalshi', externalMarketId: 'KX-1', category: 'politics', question: 'Will X happen?',
    sourceUrl: 'https://kalshi.com/markets/kx', status: 'approved', otherVenues: [], matchConfirmed: false,
    quality: { checks: [], blocked: false },
  };
  const MARKET = '0x00000000000000000000000000000000000000aa';
  const wallet = { writeContract: vi.fn() };
  const reads = (marketById: string[]) => {
    const queue = [...marketById];
    return vi.fn(async ({ functionName }: { functionName: string }) => {
      if (functionName === 'MARKET_CREATOR_ROLE') return `0x${'0'.repeat(64)}`;
      if (functionName === 'hasRole') return true;
      if (functionName === 'marketById') return queue.shift() ?? MARKET;
      if (functionName === 'amm') return '0x00000000000000000000000000000000000000bb';
      throw new Error(`unexpected read ${functionName}`);
    });
  };

  it('a run that loses the claim never sends a transaction or marks anything', async () => {
    q.approvedToPublish.mockResolvedValue([candidate]);
    q.claimForPublish.mockResolvedValue(null);
    chain.createPublicClient.mockReturnValue({ getChainId: TESTNET_CHAIN, readContract: reads([]) });
    chain.createWalletClient.mockReturnValue(wallet);
    const { POST } = await import('@/app/api/cron/promote-live-markets/route');
    const body = await (await POST(req('/api/cron/promote-live-markets', SIGN))).json();
    expect(body).toMatchObject({ attempted: 0 });
    expect(wallet.writeContract).not.toHaveBeenCalled();
    expect(q.markFailed).not.toHaveBeenCalled();
    expect(settle.markExternalSettlementFailure).not.toHaveBeenCalled();
  });

  it('when createMarket fails but the market is on the factory (raced or mined), it is recorded, not failed', async () => {
    q.approvedToPublish.mockResolvedValue([candidate]);
    q.claimForPublish.mockResolvedValue({ ...candidate, status: 'publishing' });
    live.fetchVenueMarket.mockResolvedValue(venueMarket);
    const ZERO = '0x0000000000000000000000000000000000000000';
    chain.createPublicClient.mockReturnValue({
      getChainId: TESTNET_CHAIN,
      readContract: reads([ZERO, MARKET]),
      simulateContract: vi.fn().mockRejectedValue(new Error('DuplicateMarket')),
    });
    chain.createWalletClient.mockReturnValue(wallet);
    const { POST } = await import('@/app/api/cron/promote-live-markets/route');
    const body = await (await POST(req('/api/cron/promote-live-markets', SIGN))).json();
    expect(body.results[0]).toMatchObject({ status: 'promoted', marketAddress: MARKET });
    expect(q.markFailed).not.toHaveBeenCalled();
    expect(settle.markExternalSettlementFailure).not.toHaveBeenCalled();
    expect(settle.upsertExternalSettlementPromotion).toHaveBeenCalledWith(expect.objectContaining({ status: 'PROMOTED', arcMarketAddress: MARKET }));
    expect(index.upsertGeneratedMarketIndex).toHaveBeenCalled();
    expect(q.markPublished).toHaveBeenCalledWith('c1', expect.any(String));
  });

  it('a venue that cannot be reached gives the claim back instead of failing the candidate', async () => {
    q.approvedToPublish.mockResolvedValue([candidate]);
    q.claimForPublish.mockResolvedValue({ ...candidate, status: 'publishing' });
    live.fetchVenueMarket.mockRejectedValue(new Error('502 Bad Gateway'));
    chain.createPublicClient.mockReturnValue({ getChainId: TESTNET_CHAIN, readContract: reads([]) });
    chain.createWalletClient.mockReturnValue(wallet);
    const { POST } = await import('@/app/api/cron/promote-live-markets/route');
    await POST(req('/api/cron/promote-live-markets', SIGN));
    expect(q.releaseClaim).toHaveBeenCalledWith('c1');
    expect(q.markFailed).not.toHaveBeenCalled();
    expect(wallet.writeContract).not.toHaveBeenCalled();
  });
});
