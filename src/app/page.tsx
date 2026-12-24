import LandingView from '@/components/landing/LandingView';
import { buildScope } from '@/lib/market-scope';
import { getPublicMarkets } from '@/lib/public-market-source';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Probex | Trade your take on Arc',
  description: 'Prediction markets drawn from debates on X. Compare an AI forecast with the live price, then trade YES or NO in USDC on Arc.',
};

export const dynamic = 'force-dynamic';

export default async function LandingPage() {
  const markets = await getPublicMarkets(buildScope()).catch((error) => {
    console.error('Landing markets unavailable:', error);
    return [];
  });
  return <LandingView markets={markets} />;
}
