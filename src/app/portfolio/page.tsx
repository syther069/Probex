import { Metadata } from 'next';
import { MarketNetwork } from '@/components/network/TradeNetwork';
import { marketScope } from '@/lib/market-scope';
import { getRequestNetwork } from '@/lib/request-network';
import PortfolioClient from './PortfolioClient';

export const metadata: Metadata = {
  title: 'Portfolio | Probex',
  description: 'Manage your AI prediction market stakes',
};

/** Static while the network switch is off. With it on, reading the visitor's choice makes the page dynamic. */
export default async function PortfolioPage() {
  const scope = marketScope(await getRequestNetwork());
  // In prelaunch NetworkGate shows the prelaunch panel.
  if (scope.version === 'exchange' || (scope.version === 'v3' && !scope.live)) return null;
  return <MarketNetwork id={scope.network}><PortfolioClient /></MarketNetwork>;
}
