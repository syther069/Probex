import FeedClient from './FeedClient';
import DataUnavailable from '@/components/DataUnavailable';
import { Stake } from '@/types';
import { buildScope } from '@/lib/market-scope';
import { getPublicMarkets } from '@/lib/public-market-source';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Feed | Probex',
  description: 'Recent trades on Probex.',
  // Not linked from the site yet, so kept out of search results.
  robots: { index: false, follow: false },
};

export const dynamic = 'force-dynamic';

export default async function FeedPage() {
  const initialStakes: Stake[] = [];
  const markets = await getPublicMarkets(buildScope())
    .catch((error) => {
      console.error('Feed market data unavailable:', error);
      return null;
    });

  if (!markets) {
    return <DataUnavailable />;
  }

  return (
    <FeedClient
      initialStakes={initialStakes}
      markets={markets}
      historyUnavailable={false}
    />
  );
}
