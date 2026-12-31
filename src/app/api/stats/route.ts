import { NextResponse } from 'next/server';
import { getAiRecord } from '@/lib/analytics-store';
import { marketScope } from '@/lib/market-scope';
import { apiNetwork } from '@/lib/network-selection';
import { getPlatformStats } from '@/lib/platform-stats';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const network = apiNetwork(request.url);
    // The other numbers are counted from the contracts of testnet.
    if (marketScope(network).version === 'exchange') return NextResponse.json({ aiRecord: await getAiRecord(network) }, { headers: { 'Cache-Control': 'public, s-maxage=15, stale-while-revalidate=45' } });
    const [stats, aiRecord] = await Promise.all([getPlatformStats(), getAiRecord(network)]);
    const payload = { ...stats, aiRecord };

    return NextResponse.json(payload, {
      headers: {
        'Cache-Control': 'public, s-maxage=15, stale-while-revalidate=45',
      },
    });
  } catch (error) {
    console.error('Stats API Error:', error);
    return NextResponse.json(
      {
        error: 'Stats are temporarily unavailable',
        source: 'unavailable',
      },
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

