import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getMarketSnapshot, getIndexedTotals } = vi.hoisted(() => ({ getMarketSnapshot: vi.fn(), getIndexedTotals: vi.fn() }));
vi.mock('next/cache', () => ({ unstable_cache: (loader: unknown) => loader }));
vi.mock('@/lib/market-source', () => ({ getMarketSnapshot }));
vi.mock('@/lib/indexed-markets', () => ({ getIndexedTotals }));

import { loadPlatformStats } from '@/lib/platform-stats';

const TOTALS = {
  totalMarkets: 1114, openMarkets: 46, dueMarkets: 3, resolvedMarkets: 1042, cancelledMarkets: 12,
  followPoolUsdc: 200, fadePoolUsdc: 98.9, poolValueUsdc: 298.9, accuracyEligible: 0, accuracyCorrect: 0,
};
// One chain-corrected open market with a 7 USDC pool, as the merged/stale branches would return it.
const market = { marketId: 'm', followPool: 5_000_000n, fadePool: 2_000_000n, resolved: false, outcome: 'PENDING', analysis: {} };

beforeEach(() => { getMarketSnapshot.mockReset(); getIndexedTotals.mockReset(); getIndexedTotals.mockResolvedValue(TOTALS); });

describe('platform stats use SQL totals only when the snapshot came from a fresh, verified index', () => {
  it('uses the chain-wide totals for a fresh index', async () => {
    getMarketSnapshot.mockResolvedValue({ markets: [market], source: 'neon', complete: true, fetchedAt: '', indexFresh: true });
    await expect(loadPlatformStats()).resolves.toMatchObject({ totalMarkets: 1114, totalVolume: 298.9, complete: true });
  });

  it.each([
    ['merged with chain values (index lagging)', { source: 'neon', complete: false }],
    ['stale index, chain unavailable', { source: 'neon', complete: false, stale: true }],
  ])('does NOT use the DB totals when %s', async (_name, snap) => {
    getMarketSnapshot.mockResolvedValue({ markets: [market], fetchedAt: '', ...snap });
    const stats = await loadPlatformStats();
    expect(getIndexedTotals).not.toHaveBeenCalled();
    expect(stats).toMatchObject({ totalMarkets: 1, totalVolume: 7, activeMarkets: 1, complete: false });
  });

  it('falls back to the snapshot sums if the totals query fails', async () => {
    getMarketSnapshot.mockResolvedValue({ markets: [market], source: 'neon', complete: true, fetchedAt: '', indexFresh: true });
    getIndexedTotals.mockRejectedValue(new Error('totals timed out'));
    await expect(loadPlatformStats()).resolves.toMatchObject({ totalMarkets: 1, totalVolume: 7 });
  });
});
