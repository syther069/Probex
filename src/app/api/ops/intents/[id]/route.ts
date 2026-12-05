import { NextResponse } from 'next/server';
import { arcChain } from '@/lib/contracts';
import { authorizeOpsRequest } from '@/lib/ops-auth';
import { decideIntent } from '@/lib/x-intents-store';
import { isIntentId, parseDecideBody } from '@/app/ops/intents/intent-view';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Approve or reject one waiting intent. A ladder moves as one unit; wording edits apply to this intent only.
 * Approval only queues it: the publish job puts it on chain.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = authorizeOpsRequest(request);
  if (denied) return denied;
  const { id } = await params;
  if (!isIntentId(id)) return NextResponse.json({ error: 'Invalid intent id' }, { status: 400 });
  const parsed = parseDecideBody(await request.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    const changed = await decideIntent(arcChain.id, id, parsed.decision, parsed.edits);
    if (!changed) return NextResponse.json({ error: 'Intent not found, already decided, or older than 12 hours' }, { status: 409 });
    return NextResponse.json({ id, status: parsed.decision, changed });
  } catch (error) {
    if ((error as { code?: string } | null)?.code === '23505') {
      return NextResponse.json({ error: 'That question is already live on this network. Change the wording or reject.' }, { status: 409 });
    }
    return NextResponse.json({ error: 'The decision could not be saved. Try again.' }, { status: 503 });
  }
}
