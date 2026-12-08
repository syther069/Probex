import { NextResponse } from 'next/server';
import { getPublicMarkets } from '@/lib/public-market-source';

export const dynamic = 'force-dynamic';

function boundedInteger(value: string | null, fallback: number, minimum: number, maximum: number) {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, minimum), maximum);
}

/** Public market list: Probex (V2.1) markets only, open first. Old ArcSignal markets are archived and not listed. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const limit = boundedInteger(url.searchParams.get('limit'), 160, 1, 300);
  const offset = boundedInteger(url.searchParams.get('offset'), 0, 0, 10_000);

  try {
    const all = await getPublicMarkets();
    const markets = all.slice(offset, offset + limit);

    return NextResponse.json(
      {
        markets,
        source: 'v2_1',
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
