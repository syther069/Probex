import type { Metadata } from 'next';
import AnalyticsView from '@/components/analytics/AnalyticsView';
import DataUnavailable from '@/components/DataUnavailable';
import ExchangeAnalyticsView from '@/components/exchange/ExchangeAnalyticsView';
import { getAnalytics } from '@/lib/analytics-store';
import { buildExchangeAnalytics } from '@/lib/exchange/analytics';
import { mainnetForecasts } from '@/lib/exchange/database';
import { exchangeNumbers } from '@/lib/exchange/server';
import { marketScope } from '@/lib/market-scope';
import { getNetwork } from '@/lib/networks';
import { getRequestNetwork } from '@/lib/request-network';

export async function generateMetadata(): Promise<Metadata> {
  const exchange = marketScope(await getRequestNetwork()).version === 'exchange';
  return {
    title: 'Analytics | Probex',
    description: exchange ? 'How Probex markets ended, what was traded and what the exchange holds, counted from Arc.'
      : 'How Probex markets ended, who was right (X, the market or the AI), and what was traded, counted from Arc.',
  };
}

export const dynamic = 'force-dynamic';

function unavailable(error: unknown): null {
  console.error('Analytics unavailable:', error instanceof Error ? error.message : String(error));
  return null;
}

export default async function AnalyticsPage() {
  const scope = marketScope(await getRequestNetwork());
  // In prelaunch nothing is public: NetworkGate shows the prelaunch panel and no data is read.
  if (!scope.live) return null;
  const { name, explorer, testnet, local } = getNetwork(scope.network);
  if (scope.version === 'exchange') {
    const data = await exchangeNumbers().then(async (numbers) => buildExchangeAnalytics(numbers, await mainnetForecasts(numbers.markets.map((m) => m.id)))).catch(unavailable);
    return data ? <ExchangeAnalyticsView data={data} networkName={name} explorer={local ? null : explorer} test={local} /> : <DataUnavailable />;
  }
  const read = scope.enabled ? await getAnalytics(scope.network).catch(unavailable) : null;
  if (!read) return <DataUnavailable />;
  return <AnalyticsView data={read.data} now={read.now} networkName={name} explorer={explorer} testnet={testnet} />;
}
