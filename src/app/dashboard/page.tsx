import DashboardClient from './DashboardClient';
import DataUnavailable from '@/components/DataUnavailable';
import { getPublicMarkets } from '@/lib/public-market-source';

export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  const aiAccuracy: never[] = [];
  const markets = await getPublicMarkets()
    .catch((error) => {
      console.error('Dashboard market index unavailable:', error);
      return null;
    });

  if (!markets) {
    return <DataUnavailable />;
  }

  return <DashboardClient markets={markets} aiAccuracy={aiAccuracy} />;
}
