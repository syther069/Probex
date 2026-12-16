import { NextResponse } from 'next/server';
import { arcChain } from '@/lib/contracts';
import { authorizeOpsRequest } from '@/lib/ops-auth';
import { activeArcNetwork } from '@/lib/arc-network';
import { decideIntent, getIntent, ladderSteps } from '@/lib/x-intents-store';
import { validateWording } from '@/lib/x-intents-rules';
import { priceTermsConflicts } from '@/lib/x-intents-source-terms';
import { applyEdits, editRefusal, isIntentId, parseDecideBody } from '@/app/ops/intents/intent-view';
import { settlementReview } from '@/lib/x-intents-settlement-review';
import { intentCloseTime } from '@/lib/x-intents-publish';
import { outcomeWindowProblem } from '@/lib/x-intents-window';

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
  const NOT_WAITING = 'Intent not found, already decided, or older than 12 hours';
  try {
    // Every approval loads the stored row once and re-checks it: the outcome window (a draft can wait too long or be
    // edited out of it; publication checks it once more), edited wording (it goes into termsHash, so it passes the same
    // text checks as a scanned draft) and, for a price market, every term against the oracle.
    if (parsed.decision === 'approved') {
      const intent = await getIntent(arcChain.id, id);
      if (!intent) return NextResponse.json({ error: NOT_WAITING }, { status: 409 });
      const edited = applyEdits(intent, parsed.edits);
      const close = intentCloseTime(edited);
      const issue = outcomeWindowProblem(close === null ? Number.NaN : close * 1000, Date.now());
      if (issue) return NextResponse.json({ error: 'This intent is outside the outcome window', reasons: [issue] }, { status: 400 });
      if (Object.keys(parsed.edits).length) {
        const refusal = editRefusal(intent, parsed.edits);
        if (refusal) return NextResponse.json({ error: refusal }, { status: 400 });
        const check = validateWording(edited, { network: activeArcNetwork.id });
        if (!check.ok) return NextResponse.json({ error: 'The edited wording does not pass the checks', reasons: check.reasons }, { status: 400 });
      }
      if (intent.kind === 'price') {
        const clashes = priceTermsConflicts(edited);
        if (clashes.length) return NextResponse.json({ error: 'The price wording does not match the oracle terms', reasons: clashes }, { status: 400 });
      }
      // Settlement conflicts, by severity. A confirmed contradiction in the settlement terms blocks the approval whatever
      // the acknowledgement says; uncertainty and incomplete evidence are approved only on explicit review. The edited
      // wording is the one reviewed. A ladder is approved as one unit, so every step counts.
      const steps = intent.ladderId ? await ladderSteps(arcChain.id, intent.ladderId) : [];
      const reviews = (steps.length ? steps : [intent]).map((s) => ({ s, r: settlementReview(s, s.id === intent.id ? parsed.edits : {}) }));
      const label = (s: { ladderStep: number | null }, c: string) => (s.ladderStep ? `step ${s.ladderStep}: ${c}` : c);
      const blocking = reviews.flatMap(({ s, r }) => r.blocking.map((c) => label(s, c)));
      if (blocking.length) {
        return NextResponse.json({ error: 'This draft contradicts its settlement terms. Correct the wording or reject it: it cannot be approved as it is.', reasons: blocking, blocking: true }, { status: 409 });
      }
      const warnings = reviews.flatMap(({ s, r }) => r.warnings.map((c) => label(s, c)));
      if (warnings.length && !parsed.acknowledgeConflict) {
        return NextResponse.json({ error: 'This draft has settlement warnings. Review them and confirm before approving.', reasons: warnings, needsAcknowledgement: true }, { status: 409 });
      }
    }
    const changed = await decideIntent(arcChain.id, id, parsed.decision, parsed.edits);
    if (!changed) return NextResponse.json({ error: NOT_WAITING }, { status: 409 });
    return NextResponse.json({ id, status: parsed.decision, changed });
  } catch (error) {
    if ((error as { code?: string } | null)?.code === '23505') {
      return NextResponse.json({ error: 'That question is already live on this network. Change the wording or reject.' }, { status: 409 });
    }
    return NextResponse.json({ error: 'The decision could not be saved. Try again.' }, { status: 503 });
  }
}
