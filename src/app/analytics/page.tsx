import type { Metadata } from 'next';
import AnalyticsView from '@/components/analytics/AnalyticsView';
import DataUnavailable from '@/components/DataUnavailable';
import { getAnalytics } from '@/lib/analytics-store';
import { buildScope } from '@/lib/market-scope';
import { getNetwork } from '@/lib/networks';

export const metadata: Metadata = {
  title: 'Analytics | Probex',
  description: 'How Probex markets ended, who was right (X, the market or the AI), and what was traded, counted from Arc.',
};

export const dynamic = 'force-dynamic';

export default async function AnalyticsPage() {
  const scope = buildScope();
  // In prelaunch nothing is public: NetworkGate shows the prelaunch panel and no data is read.
  if (!scope.live) return null;
  const read = scope.enabled
    ? await getAnalytics(scope.network).catch((error) => {
      console.error('Analytics unavailable:', error instanceof Error ? error.message : String(error));
      return null;
    })
    : null;
  if (!read) return <DataUnavailable />;
  const { name, explorer, testnet } = getNetwork(scope.network);
  return <AnalyticsView data={read.data} now={read.now} networkName={name} explorer={explorer} testnet={testnet} />;
}
