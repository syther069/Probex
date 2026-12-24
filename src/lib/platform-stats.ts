import { unstable_cache } from 'next/cache';
import { formatUnits } from 'viem';
import type { MarketSource } from './market-source';
import { buildScope } from './market-scope';
import { getPublicMarkets } from './public-market-source';

export interface PlatformStats {
  totalVolume: number;
  activeMarkets: number;
  totalMarkets: number;
  accuracy: number | null;
  accuracySampleSize: number;
  source: MarketSource;
  complete: boolean;
}

export async function loadPlatformStats(): Promise<PlatformStats> {
  // Public counts cover only Probex (V2.1) markets: old ArcSignal markets are archived and not counted.
  const markets = await getPublicMarkets(buildScope());

  let totalVolumeUsdc = 0;
  let activeMarkets = 0;
  let resolvedMarkets = 0;
  let correctMarkets = 0;
  for (const market of markets) {
    // V2 markets carry their locked collateral in followPool and 0 in fadePool.
    totalVolumeUsdc += Number(formatUnits(BigInt(market.followPool), 6));
    totalVolumeUsdc += Number(formatUnits(BigInt(market.fadePool), 6));
    if (!market.resolved && market.status === 'OPEN') activeMarkets++;
    if (
      market.analysis?.oracle?.settlementModel === 'ai-agreement-v1'
      && market.resolved
      && (market.outcome === 'FOLLOW' || market.outcome === 'FADE')
    ) {
      resolvedMarkets++;
      if (market.outcome === 'FOLLOW') correctMarkets++;
    }
  }

  return {
    totalVolume: Math.round(totalVolumeUsdc * 100) / 100,
    activeMarkets,
    totalMarkets: markets.length,
    source: 'neon',
    complete: true,
    accuracySampleSize: resolvedMarkets,
    accuracy: resolvedMarkets > 0
      ? Math.round((correctMarkets / resolvedMarkets) * 1_000) / 10
      : null,
  };
}

export const getPlatformStats = unstable_cache(
  loadPlatformStats,
  ['platform-stats-public-v2_1'],
  { revalidate: 15 },
);
