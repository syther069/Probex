import { NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { getLiveMarketIntelligence } from '@/lib/markets/liveMarketAggregator';
import { expireStale, queueCandidates } from '@/lib/markets/promotion-queue';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Adds external venue markets to the operator promotion queue (rebuild plan Phase 3). Writes only to the database and
 * never signs, so it takes the read-only CRON_SECRET. Off unless ENABLE_PROMOTION_QUEUE=true.
 */
async function run(request: Request) {
  const authorization = authorizeCronRequest(request);
  if (!authorization.ok) return authorization.response;
  if (process.env.ENABLE_PROMOTION_QUEUE !== 'true') {
    return NextResponse.json({ skipped: true, reason: 'ENABLE_PROMOTION_QUEUE is not true' });
  }
  try {
    const live = await getLiveMarketIntelligence();
    const queued = await queueCandidates(live.markets);
    const expired = await expireStale();
    return NextResponse.json({ queued, expired, sources: live.statuses });
  } catch (error) {
    console.error('Promotion queue failed:', error);
    return NextResponse.json({ error: 'Promotion queue failed. Has migration 012 been applied?' }, { status: 503 });
  }
}

export async function GET(request: Request) { return run(request); }
export async function POST(request: Request) { return run(request); }
