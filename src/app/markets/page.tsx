import MarketsClient from './MarketsClient';
import DataUnavailable from '@/components/DataUnavailable';
import { getPublicMarkets } from '@/lib/public-market-source';
import { getSignalCoverage } from '@/lib/signal-intelligence/repository';
import { getPlatformStats } from '@/lib/platform-stats';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Markets | Probex',
  description: 'Open prediction markets on Arc, with the market price and the AI forecast side by side.',
};

export const dynamic = 'force-dynamic';

// The markets page lists Probex markets only; other venues (Polymarket, Kalshi, Manifold) are not shown (owner decision, 2026-12-17).
export default async function MarketsPage() {
  const [markets, coverage, stats] = await Promise.all([
    getPublicMarkets().catch((error) => {
      console.error('Markets index unavailable:', error);
      return null;
    }),
    getSignalCoverage(undefined, 320).catch(() => []),
    getPlatformStats().catch(() => null)]);

  if (!markets) {
    return <DataUnavailable />;
  }

  return (
    <MarketsClient
      markets={markets}
      renderedAt={Math.floor(Date.now() / 1000)}
      signalCoverage={Object.fromEntries(coverage.map(record => [record.marketId, record]))}
      aiRecord={stats && stats.complete ? { accuracyPercent: stats.accuracy, sampleSize: stats.accuracySampleSize } : null}
    />
  );
}
