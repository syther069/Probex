import { NextResponse } from 'next/server';
import { marketScope } from '@/lib/market-scope';
import { apiNetwork } from '@/lib/network-selection';
import { getPublicMarkets } from '@/lib/public-market-source';

export const dynamic = 'force-dynamic';

function boundedInteger(value: string | null, fallback: number, minimum: number, maximum: number) {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, minimum), maximum);
}

/**
 * Public market list of one network (`?network=`, default the build network): current Probex markets only, open first.
 * Old ArcSignal markets are archived and not listed.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const limit = boundedInteger(url.searchParams.get('limit'), 160, 1, 300);
  const offset = boundedInteger(url.searchParams.get('offset'), 0, 0, 10_000);

  try {
    const scope = marketScope(apiNetwork(req.url));
    const all = await getPublicMarkets(scope);
    const markets = all.slice(offset, offset + limit);

    return NextResponse.json(
      {
        markets,
        source: scope.version,
        complete: offset + limit >= all.length,
        fetchedAt: new Date().toISOString(),
      },
      {
        headers: {
          'Cache-Control': 'public, s-maxage=10, stale-while-revalidate=50',
        },
      }
    );
  } catch (error) {
    console.error('Markets index unavailable:', error);
    return NextResponse.json(
      { error: 'Markets are temporarily unavailable', markets: [], source: 'unavailable' },
      {
        status: 503,
        headers: {
          'Cache-Control': 'no-store',
          'Retry-After': '30',
        },
      },
    );
  }
}
