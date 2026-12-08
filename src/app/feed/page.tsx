import FeedClient from './FeedClient';
import DataUnavailable from '@/components/DataUnavailable';
import { Stake } from '@/types';
import { getPublicMarkets } from '@/lib/public-market-source';

export const dynamic = 'force-dynamic';

export default async function FeedPage() {
  const initialStakes: Stake[] = [];
  const markets = await getPublicMarkets()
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
