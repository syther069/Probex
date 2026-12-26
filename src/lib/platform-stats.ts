import { unstable_cache } from 'next/cache';
import { formatUnits } from 'viem';
import type { MarketSource } from './market-source';
import { buildScope } from './market-scope';
import { getPublicMarkets } from './public-market-source';

export interface PlatformStats {
  /** USDC the markets hold now. This is not what was traded: Analytics counts that. */
  lockedUsdc: number;
  activeMarkets: number;
  totalMarkets: number;
  source: MarketSource;
  complete: boolean;
}

export async function loadPlatformStats(): Promise<PlatformStats> {
  // Public counts cover only Probex (V2.1) markets: old ArcSignal markets are archived and not counted.
  const markets = await getPublicMarkets(buildScope());

  let lockedUsdc = 0;
  let activeMarkets = 0;
  for (const market of markets) {
    // V2 markets carry their locked collateral in followPool and 0 in fadePool.
    lockedUsdc += Number(formatUnits(BigInt(market.followPool), 6));
    lockedUsdc += Number(formatUnits(BigInt(market.fadePool), 6));
    if (!market.resolved && market.status === 'OPEN') activeMarkets++;
  }

  return {
    lockedUsdc: Math.round(lockedUsdc * 100) / 100,
    activeMarkets,
    totalMarkets: markets.length,
    source: 'neon',
    complete: true,
  };
}

export const getPlatformStats = unstable_cache(
  loadPlatformStats,
  ['platform-stats-public-v2_1-locked'],
  { revalidate: 15 },
);
