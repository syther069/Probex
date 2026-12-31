import LandingView from '@/components/landing/LandingView';
import { marketScope } from '@/lib/market-scope';
import { getPublicMarkets } from '@/lib/public-market-source';
import { getRequestNetwork } from '@/lib/request-network';
import type { Metadata } from 'next';

const DESCRIPTION = {
  testnet: 'Prediction markets drawn from debates on X. Compare an AI forecast with the live price, then trade YES or NO in USDC on Arc.',
  mainnet: 'Prediction markets on real questions. Compare an AI forecast with the live price, then trade YES or NO in USDC on Arc.',
};

export async function generateMetadata(): Promise<Metadata> {
  return { title: 'Probex | Trade your take on Arc', description: DESCRIPTION[await getRequestNetwork()] };
}

export const dynamic = 'force-dynamic';

export default async function LandingPage() {
  const network = await getRequestNetwork();
  const markets = await getPublicMarkets(marketScope(network)).catch((error) => {
    console.error('Landing markets unavailable:', error);
    return null;
  });
  return <LandingView markets={markets} network={network} />;
}
