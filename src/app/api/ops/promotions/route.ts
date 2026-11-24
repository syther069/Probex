import { NextResponse } from 'next/server';
import { authorizeOpsRequest } from '@/lib/ops-auth';
import { getLiveMarketIntelligence } from '@/lib/markets/liveMarketAggregator';
import { expireStale, listCandidates, queueCandidates } from '@/lib/markets/promotion-queue';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/** Promotion candidates for review: waiting ones first, biggest cross-venue odds gap first. */
export async function GET(request: Request) {
  const denied = authorizeOpsRequest(request);
  if (denied) return denied;
  try {
    return NextResponse.json({ candidates: await listCandidates() });
  } catch {
    return NextResponse.json({ error: 'The promotion queue is unavailable. Has migration 012 been applied?' }, { status: 503 });
  }
}

/** `{ "action": "refresh" }` re-reads the venues and queues new candidates now (no chain transaction). */
export async function POST(request: Request) {
  const denied = authorizeOpsRequest(request);
  if (denied) return denied;
  const body = await request.json().catch(() => ({})) as { action?: string };
  if (body.action !== 'refresh') return NextResponse.json({ error: 'action must be "refresh"' }, { status: 400 });
  try {
    const live = await getLiveMarketIntelligence();
    const queued = await queueCandidates(live.markets);
    const expired = await expireStale();
    return NextResponse.json({ queued, expired });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Refresh failed' }, { status: 502 });
  }
}
