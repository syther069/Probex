import { NextResponse } from 'next/server';
import { getSignalCoverage, getSignals } from '@/lib/signal-intelligence/repository';
import { getMarketAnchors } from '@/lib/signal-intelligence/anchors';
import { getLatestPulse } from '@/lib/x-pulse';
import { forecastDatabase } from '@/lib/exchange/database';
import { marketScope } from '@/lib/market-scope';
import { apiNetwork } from '@/lib/network-selection';

export const dynamic = 'force-dynamic';
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!id || id.length > 200) return NextResponse.json({ error: 'Invalid market ID' }, { status: 400 });
  const scope = marketScope(apiNetwork(request.url));
  // Without a database of its own mainnet never had a forecast. That is known, and no error.
  if (scope.version === 'exchange' && !forecastDatabase()) return NextResponse.json({ signals: [], coverage: null, anchors: [], pulse: null });
  try {
    const [signals, coverage, anchors, pulse] = await Promise.all([
      getSignals(id, 'latest', scope),
      getSignalCoverage(id, undefined, scope),
      // Anchors and X Pulse are optional extras; never let them break the signal panel.
      getMarketAnchors(id, scope).catch(() => []),
      getLatestPulse(id, scope).catch(() => null),
    ]);
    return NextResponse.json({ signals, coverage: coverage[0] ?? null, anchors, pulse });
  }
  catch { return NextResponse.json({ error: 'Signal records are temporarily unavailable.' }, { status: 503 }); }
}
