import type { Metadata } from 'next';
import { MarketNetwork } from '@/components/network/TradeNetwork';
import { marketScope } from '@/lib/market-scope';
import { getRequestNetwork } from '@/lib/request-network';
import ProfileClient from '../ProfileClient';

export const metadata: Metadata = { title: 'Profile | Probex' };

export default async function ProfilePage() {
  const scope = marketScope(await getRequestNetwork());
  // In prelaunch NetworkGate shows the prelaunch panel.
  if (scope.version === 'exchange' || (scope.version === 'v3' && !scope.live)) return null;
  return <MarketNetwork id={scope.network}><ProfileClient /></MarketNetwork>;
}
