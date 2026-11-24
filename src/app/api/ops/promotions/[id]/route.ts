import { NextResponse } from 'next/server';
import { authorizeOpsRequest } from '@/lib/ops-auth';
import { decideCandidate, retryFailed } from '@/lib/markets/promotion-queue';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Approve, reject or retry one candidate. Approval only marks it; the promote-live-markets job creates the market on
 * Arc (and spends the seed liquidity) on its next run, after re-checking the venue.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = authorizeOpsRequest(request);
  if (denied) return denied;
  const { id } = await params;
  const body = await request.json().catch(() => ({})) as { decision?: string; confirmMatch?: unknown };
  if (body.decision === 'retry') {
    const changed = await retryFailed(id).catch(() => false);
    if (!changed) return NextResponse.json({ error: 'Candidate not found or not failed' }, { status: 409 });
    return NextResponse.json({ id, status: 'approved' });
  }
  if (body.decision !== 'approved' && body.decision !== 'rejected') {
    return NextResponse.json({ error: 'decision must be "approved", "rejected" or "retry"' }, { status: 400 });
  }
  const changed = await decideCandidate(id, body.decision, { confirmMatch: body.confirmMatch === true }).catch(() => false);
  if (!changed) {
    return NextResponse.json({ error: 'Candidate not found, already decided, blocked by a quality check, or closing within 24 hours' }, { status: 409 });
  }
  return NextResponse.json({ id, status: body.decision });
}
