import { unstable_cache } from 'next/cache';
import { formatUnits } from 'viem';
import { getMarketSnapshot, type MarketSource } from './market-source';
import { arcChain } from './contracts';
import { getIndexedTotals } from './indexed-markets';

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
  const snapshot = await getMarketSnapshot(160, 0);
  // When the snapshot comes from a fresh, verified index, use one chain-wide SQL aggregate instead of summing the
  // latest 160 rows. A merged or stale snapshot holds chain-corrected values the DB rows may not have, so sum it.
  const t = snapshot.indexFresh ? await getIndexedTotals(arcChain.id).catch((error) => {
    console.warn('Indexed totals unavailable; summing the snapshot:', error);
    return null;
  }) : null;
  if (t) {
    return {
      totalVolume: t.poolValueUsdc,
      activeMarkets: t.openMarkets,
      totalMarkets: t.totalMarkets,
      source: snapshot.source,
      complete: true,
      accuracySampleSize: t.accuracyEligible,
      accuracy: t.accuracyEligible > 0 ? Math.round((t.accuracyCorrect / t.accuracyEligible) * 1_000) / 10 : null,
    };
  }
  const { markets } = snapshot;

  let totalVolumeUsdc = 0;
  let activeMarkets = 0;
  let resolvedMarkets = 0;
  let correctMarkets = 0;
  for (const market of markets) {
    totalVolumeUsdc += Number(formatUnits(market.followPool, 6));
    totalVolumeUsdc += Number(formatUnits(market.fadePool, 6));
    if (!market.resolved) activeMarkets++;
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
    source: snapshot.source,
    complete: snapshot.complete,
    accuracySampleSize: resolvedMarkets,
    accuracy: resolvedMarkets > 0
      ? Math.round((correctMarkets / resolvedMarkets) * 1_000) / 10
      : null,
  };
}

export const getPlatformStats = unstable_cache(
  loadPlatformStats,
  ['platform-stats-v2-index-only'],
  { revalidate: 15 },
);
