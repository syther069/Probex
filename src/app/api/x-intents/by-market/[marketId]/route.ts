import { NextResponse } from 'next/server';
import { marketScope } from '@/lib/market-scope';
import { apiNetwork } from '@/lib/network-selection';
import { validMarketId } from '@/lib/v2-api';
import { knownActivityState, knownHeatFlags, type XIntentLive } from '@/lib/x-intent-display';

export const dynamic = 'force-dynamic';

const num = (v: unknown) => (typeof v === 'number' ? v : Number(v));

/** Public read for the market page: the live heat of the X Intent published as this market, scoped to this network. */
export async function GET(request: Request, { params }: { params: Promise<{ marketId: string }> }) {
  const { marketId } = await params;
  if (!marketId || !validMarketId(marketId)) return NextResponse.json({ error: 'Invalid market ID' }, { status: 400 });

  let live: XIntentLive | null = null;
  const scope = marketScope(apiNetwork(request.url));
  try {
    const rows = await scope.sql()`
      select * from x_intents
      where chain_id = ${scope.chainId} and published_market_id = ${marketId}
      limit 1`;
    const row = rows[0];
    if (row && Number.isFinite(num(row.heat)) && Number.isFinite(num(row.peak_heat))) {
      live = {
        heat: num(row.heat), peakHeat: num(row.peak_heat), heatFlags: knownHeatFlags(row.heat_flags), status: String(row.status),
        // select * so this read works before and after migration 016; older rows have no activity state.
        activityState: knownActivityState(row.activity_state),
      };
    }
  } catch (error) {
    // Display only. 42P01: migration 014 is not applied yet, so there is nothing to show.
    if ((error as { code?: string })?.code !== '42P01') console.warn('x-intents by-market read failed:', error);
  }
  return NextResponse.json({ live }, { headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300' } });
}
