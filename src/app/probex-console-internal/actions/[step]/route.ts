import { NextResponse, type NextRequest } from 'next/server';
import { actionTablesReady } from '@/lib/admin/action-store';
import { actionsRefusal, queueMismatch, wrongNetwork } from '@/lib/admin/action-gate';
import { ActionRefused, type Payload } from '@/lib/admin/action-types';
import { cancelAction, handlerFor, runAction, runNow, scheduleAction, waitSeconds } from '@/lib/admin/actions';
import { consoleRequestContext, notFoundResponse, refusalResponse } from '@/lib/admin/guard';
import { ADMIN_COOKIE, readSession } from '@/lib/admin/session';
import { beginActionConfirmation, ConsoleRefused, requireFreshPasskey } from '@/lib/admin/webauthn';
import { catchUpIndex, refreshMarkets } from '@/lib/market-indexer';
import { indexTarget } from '@/lib/market-index-targets';
import { isNetworkId, type NetworkId } from '@/lib/networks';

/**
 * Owner console actions, reached only as /<ADMIN_CONSOLE_PATH>/actions/<step> (src/proxy.ts). POST, same origin and a
 * live session, or a 404.
 *   prepare  checks the request against the database and the chain, and returns the exact payload with a passkey
 *            challenge bound to it.
 *   confirm  needs a fresh passkey answer for that payload. The digest was stored at prepare, so a payload the server
 *            did not build itself can never pass. Then the action is queued, and run at once when it has no wait.
 *   cancel   stops a waiting action. A session is enough: stopping must be quick, and it can move nothing.
 *   run      starts a waiting action once its wait is over. A session is enough: the passkey confirmed it already.
 *   states   brings the state and result of every unfinished market up to the chain, in one quick request.
 *   sync     the same, and then the events since the last update, for a while. The page repeats it until it is complete.
 *            For both a session is enough: they read the chain and move nothing.
 */
export const dynamic = 'force-dynamic';
/** An AI forecast makes one search and asks each agent after the other. Everything else is done in 120 seconds. */
export const maxDuration = 300;

/** Leaves room within maxDuration for the step that starts last. */
const SYNC_BUDGET_MS = 40_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });
const record = (value: unknown): Payload => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Payload) : {});

async function requireReady(network: NetworkId): Promise<void> {
  const refusal = actionsRefusal(network);
  if (refusal) throw new ActionRefused(refusal, 503);
  if (!await actionTablesReady(network)) throw new ActionRefused('Console actions need migrations 018 and 019 on this network', 503);
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ step: string }> }) {
  const ctx = consoleRequestContext(request);
  if (!ctx) return notFoundResponse();
  const session = await readSession(ctx.store, request.cookies.get(ADMIN_COOKIE)?.value, ctx.now);
  if (!session) return notFoundResponse();
  const { step } = await params;
  const body = record(await request.json().catch(() => null));
  try {
    const network = body.network;
    if (typeof network !== 'string' || !isNetworkId(network)) throw new ActionRefused('Unknown network', 400);
    if (step === 'sync' || step === 'states') {
      // The indexer writes to the build network's database only.
      const mismatch = queueMismatch(network);
      if (mismatch) throw new ActionRefused(mismatch, 503);
      const target = indexTarget(network);
      if (!target) throw new ActionRefused('No market contracts are configured on this network', 503);
      if (step === 'states') return json({ updated: (await refreshMarkets(target)).updated });
      // Results first: the events can take many rounds. The rest goes on when this fails.
      await refreshMarkets(target).catch((error) => console.error('Market states could not be refreshed:', error instanceof Error ? error.message : String(error)));
      return json({ sync: await catchUpIndex(target, { budgetMs: SYNC_BUDGET_MS }) });
    }
    if (step === 'cancel' || step === 'run') {
      if (typeof body.id !== 'string' || !UUID.test(body.id)) throw new ActionRefused('Invalid action id', 400);
      if (step === 'run') {
        await requireReady(network);
        const report = await runNow(network, body.id, session.passkeyId);
        if (!report) throw new ActionRefused('Not run: its wait is not over, or it already started, finished or was cancelled');
        return json({ report });
      }
      if (!await cancelAction(network, body.id, session.passkeyId)) throw new ActionRefused('Too late to cancel: it already started or finished');
      return json({ cancelled: true });
    }
    if (step !== 'prepare' && step !== 'confirm') return notFoundResponse();
    const kind = typeof body.kind === 'string' ? body.kind : '';
    const handler = handlerFor(kind);
    const wrong = wrongNetwork(network, handler);
    if (wrong) throw new ActionRefused(wrong, 400);
    await requireReady(network);
    if (step === 'prepare') {
      const { payload, summary } = await handler.prepare(network, record(body.input));
      const options = await beginActionConfirmation(ctx, session, { network, kind, payload });
      return json({ payload, summary, waitSeconds: waitSeconds(network, handler), options });
    }
    const payload = record(body.payload);
    await requireFreshPasskey(ctx, session, { network, kind, payload }, body.response as never);
    const scheduled = await scheduleAction(network, kind, payload, session.passkeyId);
    const report = scheduled.waitSeconds === 0 ? await runAction(network, scheduled.id) : null;
    return json({ ...scheduled, report });
  } catch (error) {
    if (error instanceof ActionRefused) return json({ error: error.message, ...error.extra }, error.status);
    if (error instanceof ConsoleRefused) return refusalResponse(error);
    console.error(`Console action ${step} failed:`, error instanceof Error ? error.message : String(error));
    return json({ error: step === 'confirm' || step === 'run' ? 'The action could not be completed. Check the action list before trying again.' : 'The request could not be completed. Try again.' }, 503);
  }
}

export function GET() {
  return notFoundResponse();
}
