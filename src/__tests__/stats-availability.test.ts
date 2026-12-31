import { beforeEach, describe, expect, it, vi } from 'vitest';

const getPublicMarkets = vi.fn();
const getPlatformStats = vi.fn();

vi.mock('next/cache', () => ({
  unstable_cache: (loader: unknown) => loader,
}));

vi.mock('@/lib/public-market-source', () => ({
  getPublicMarkets,
}));

const getAiRecord = vi.fn();
vi.mock('@/lib/analytics-store', () => ({ getAiRecord }));

vi.mock('@/lib/platform-stats', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/platform-stats')>();
  return {
    ...original,
    getPlatformStats,
  };
});

describe('stats availability behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet'); vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'true');
  });

  it('keeps zero stats when there are no public markets', async () => {
    getPublicMarkets.mockResolvedValue([]);
    const { loadPlatformStats } = await import('@/lib/platform-stats');

    await expect(loadPlatformStats()).resolves.toEqual({
      lockedUsdc: 0,
      activeMarkets: 0,
      totalMarkets: 0,
      source: 'neon',
      complete: true,
    });
  });

  it('counts only the public markets: open ones are active, the USDC they hold is not called volume', async () => {
    getPublicMarkets.mockResolvedValue([
      { marketId: 'a', followPool: '5000000', fadePool: '0', resolved: false, status: 'OPEN', outcome: 'PENDING' },
      { marketId: 'b', followPool: '2000000', fadePool: '0', resolved: false, status: 'PENDING_RESOLUTION', outcome: 'PENDING' },
      { marketId: 'c', followPool: '1000000', fadePool: '0', resolved: true, status: 'RESOLVED', outcome: 'FOLLOW' },
    ]);
    const { loadPlatformStats } = await import('@/lib/platform-stats');

    await expect(loadPlatformStats()).resolves.toMatchObject({ totalMarkets: 3, activeMarkets: 1, lockedUsdc: 8 });
  });

  it('does not convert a complete source failure into zero stats', async () => {
    getPublicMarkets.mockRejectedValue(new Error('market sources unavailable'));
    const { loadPlatformStats } = await import('@/lib/platform-stats');

    await expect(loadPlatformStats()).rejects.toThrow('market sources unavailable');
  });

  it('gives the AI record of the Analytics page, and still answers without it', async () => {
    const { GET } = await import('@/app/api/stats/route');
    getPlatformStats.mockResolvedValue({ lockedUsdc: 8, activeMarkets: 1, totalMarkets: 3, source: 'neon', complete: true });
    getAiRecord.mockResolvedValue({ right: 2, total: 4 });
    await expect((await GET(new Request('https://x.test/api/stats'))).json()).resolves.toMatchObject({ totalMarkets: 3, aiRecord: { right: 2, total: 4 } });
    getAiRecord.mockResolvedValue(null);
    await expect((await GET(new Request('https://x.test/api/stats'))).json()).resolves.toMatchObject({ totalMarkets: 3, aiRecord: null });
  });

  it('gives mainnet its own AI record and none of the numbers of testnet', async () => {
    const { GET } = await import('@/app/api/stats/route');
    getAiRecord.mockResolvedValue({ right: 1, total: 1 });
    await expect((await GET(new Request('https://x.test/api/stats?network=mainnet'))).json()).resolves.toEqual({ aiRecord: { right: 1, total: 1 } });
    expect(getAiRecord).toHaveBeenCalledWith('mainnet'); expect(getPlatformStats).not.toHaveBeenCalled();
  });

  it('returns an explicit retryable 503 when stats are unavailable', async () => {
    getPlatformStats.mockRejectedValue(new Error('database unavailable'));
    const { GET } = await import('@/app/api/stats/route');

    const response = await GET(new Request('https://x.test/api/stats'));
    await expect(response.json()).resolves.toEqual({
      error: 'Stats are temporarily unavailable',
      source: 'unavailable',
    });
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('retry-after')).toBe('30');
  });
});
