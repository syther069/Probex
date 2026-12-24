import { NextResponse } from 'next/server';
import { getLatestMoveNote } from '@/lib/price-moves';
import { marketScope } from '@/lib/market-scope';
import { apiNetwork } from '@/lib/network-selection';

export const dynamic = 'force-dynamic';
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!id || id.length > 200) return NextResponse.json({ error: 'Invalid market ID' }, { status: 400 });
  const scope = marketScope(apiNetwork(request.url));
  // Optional extra: a missing table or DB hiccup just means "no note".
  const note = await getLatestMoveNote(id, scope).catch(() => null);
  return NextResponse.json({ note }, { headers: { 'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=120' } });
}
