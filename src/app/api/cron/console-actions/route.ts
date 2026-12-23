import { NextResponse } from 'next/server';
import { actionTablesReady } from '@/lib/admin/action-store';
import { queueMismatch } from '@/lib/admin/action-gate';
import { runDueActions } from '@/lib/admin/actions';
import { authorizeCronRequest } from '@/lib/cron-auth';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 120;

/**
 * Runs owner console actions whose wait is over (mainnet publishes and proposals wait 10 minutes). It decides nothing
 * itself: every row was confirmed with a passkey, runs at most once, and is checked again before it acts.
 */
async function consoleActions(request: Request) {
  const authorization = authorizeCronRequest(request, { signing: true });
  if (!authorization.ok) return authorization.response;
  const { network } = authorization;
  const mismatch = queueMismatch(network);
  if (mismatch) return NextResponse.json({ skipped: true, reason: mismatch });
  try {
    if (!await actionTablesReady(network)) return NextResponse.json({ skipped: true, reason: 'migrations 018 and 019 are not applied' });
    const { stale, ran } = await runDueActions(network);
    return NextResponse.json({ stale, ran });
  } catch (error) {
    console.error('Console actions job failed:', error instanceof Error ? error.message : String(error));
    return NextResponse.json({ error: 'Console actions could not run' }, { status: 503 });
  }
}

export const GET = consoleActions;
export const POST = consoleActions;
