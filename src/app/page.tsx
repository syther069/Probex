import LandingView from '@/components/landing/LandingView';
import { getPublicMarkets } from '@/lib/public-market-source';

export const dynamic = 'force-dynamic';

export default async function LandingPage() {
  const markets = await getPublicMarkets().catch((error) => {
    console.error('Landing markets unavailable:', error);
    return [];
  });
  return <LandingView markets={markets} />;
}
