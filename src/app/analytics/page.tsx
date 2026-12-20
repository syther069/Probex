import nextDynamic from 'next/dynamic';
import DataUnavailable from '@/components/DataUnavailable';
import AnalyticsLoading from './loading';
import { buildMarketAnalytics } from '@/lib/market-analytics';
import { getMarketSnapshot } from '@/lib/market-source';
import { getIndexedTotals } from '@/lib/indexed-markets';
import { arcChain } from '@/lib/contracts';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Analytics | Probex',
  description: 'Volume, markets and AI forecast accuracy on Probex, read from the on-chain index.',
};

const AnalyticsClient = nextDynamic(() => import('./AnalyticsClient'), {
  loading: () => <AnalyticsLoading />,
});

export const dynamic = 'force-dynamic';

export default async function AnalyticsPage() {
  const analytics = await getMarketSnapshot(160, 0)
    .then(async (snapshot) => buildMarketAnalytics(
      snapshot,
      // Chain-wide totals when the index is the source; the snapshot itself is capped.
      snapshot.indexFresh ? await getIndexedTotals(arcChain.id).catch(() => null) : null,
    ))
    .catch((error) => {
      console.error('Analytics data unavailable:', error);
      return null;
    });

  if (!analytics) {
    return <DataUnavailable />;
  }

  return <AnalyticsClient {...analytics} />;
}