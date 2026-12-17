import MarketsClient from './MarketsClient';
import DataUnavailable from '@/components/DataUnavailable';
import { getPublicMarkets } from '@/lib/public-market-source';
import { getSignalCoverage } from '@/lib/signal-intelligence/repository';
import { getLiveMarketIntelligence } from '@/lib/markets/liveMarketAggregator';
import { getPlatformStats } from '@/lib/platform-stats';

export const dynamic = 'force-dynamic';

export default async function MarketsPage() {
  const [markets, coverage, liveIntelligence, stats] = await Promise.all([
    getPublicMarkets().catch((error) => {
      console.error('Markets index unavailable:', error);
      return null;
    }),
    getSignalCoverage(undefined, 320).catch(() => []),
    getLiveMarketIntelligence().catch((error) => {
      console.warn('Live external market intelligence unavailable:', error);
      return null;
    }),
    getPlatformStats().catch(() => null)]);

  if (!markets && !liveIntelligence) {
    return <DataUnavailable />;
  }

  return (
    <MarketsClient
      markets={markets ?? []}
      signalCoverage={Object.fromEntries(coverage.map(record => [record.marketId, record]))}
      liveMarkets={liveIntelligence?.markets ?? []}
      aiRecord={stats && stats.complete ? { accuracyPercent: stats.accuracy, sampleSize: stats.accuracySampleSize } : null}
      liveMarketStatuses={liveIntelligence?.statuses ?? [
        { source: 'polymarket', ok: false, count: 0, error: 'Live market source temporarily unavailable.' },
        { source: 'kalshi', ok: false, count: 0, error: 'Live market source temporarily unavailable.' },
        { source: 'manifold', ok: false, count: 0, error: 'Live market source temporarily unavailable.' },
      ]}
    />
  );
}
