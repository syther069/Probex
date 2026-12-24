import { NextResponse } from 'next/server';
import { marketScope } from '@/lib/market-scope';
import { apiNetwork } from '@/lib/network-selection';
import { networkEnv } from '@/lib/networks-server';
import { spentInLastDay } from '@/lib/router-trades';
import { tradeBlocked } from '@/lib/trade-country';
import { isPortfolioAddress } from '@/lib/v2_1-portfolio';

export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'private, no-store' };

/**
 * What the site asks before every V3 buy: may this visitor open new trades, and how much has the wallet bought for in the
 * last 24 hours. `x-vercel-ip-country` is set by Vercel from the visitor's IP address; it is compared here and not stored.
 * An answer that cannot be worked out is an error, and the site then sends no buy.
 */
export async function GET(req: Request) {
  const address = new URL(req.url).searchParams.get('address') ?? '';
  if (!isPortfolioAddress(address)) return NextResponse.json({ error: 'Valid wallet address is required' }, { status: 400, headers: noStore });
  const scope = marketScope(apiNetwork(req.url));
  if (scope.version !== 'v3' || !scope.live) return NextResponse.json({ error: 'Trading is not open on this network' }, { status: 404, headers: noStore });
  try {
    const blocked = tradeBlocked(req.headers.get('x-vercel-ip-country'), networkEnv('TRADE_BLOCKED_COUNTRIES', scope.network));
    const spent = blocked ? 0n : await spentInLastDay(scope.network, address);
    return NextResponse.json({ blocked, spentRaw: spent.toString() }, { headers: noStore });
  } catch (error) {
    console.error('Trade check unavailable:', error);
    return NextResponse.json({ error: 'The trade limits could not be checked' }, { status: 503, headers: { ...noStore, 'Retry-After': '15' } });
  }
}
