import { createHash, randomUUID } from 'node:crypto';
import type { NetworkId } from '@/lib/networks';
import { ACTION_HANDLERS } from './action-handlers';
import { actionsRefusal } from './action-gate';
import { sqlActionStore, type ActionStore, type AdminAction, type FinalStatus } from './action-store';
import { ActionRefused, type ActionHandler, type Payload } from './action-types';
import { audit } from './audit-log';
import { showOnSite } from './site-refresh';
import { canonicalJson } from './webauthn';

/**
 * Console actions (mainnet plan 6.7, PR 9). Order for every action: a fresh passkey for the exact payload (the route),
 * an audit row, a queue row, then the run. On mainnet a publish or a proposal waits 10 minutes and can be cancelled;
 * everything else, and everything on testnet, is due at once. Nothing runs on a schedule: the owner presses Run now.
 */
export const MAINNET_WAIT_SECONDS = 600;
/** A confirmation is not acted on hours later, when what it was based on may have changed. */
export const MAX_LATE_MS = 6 * 3_600_000;
/** Longer than any run can take (the routes stop at 120 seconds). */
export const STALE_RUN_MINUTES = 15;

/** Who acts when a run ends or is swept: the owner confirmed it, the console carried it out. */
const RUNNER = 'console-actions';

export type ActionDeps = {
  store: ActionStore;
  handlers: Record<string, ActionHandler>;
  audit: typeof audit;
  refusal: (network: NetworkId) => string | null;
  now: () => Date;
  /** Brings the market of a settlement action up to date on the public pages, and says how that went. */
  refresh: (network: NetworkId, market: string, txHash: string) => Promise<string>;
};

function deps(network: NetworkId, over: Partial<ActionDeps>): ActionDeps {
  return { store: over.store ?? sqlActionStore(network), handlers: over.handlers ?? ACTION_HANDLERS, audit: over.audit ?? audit,
    refusal: over.refusal ?? actionsRefusal, now: over.now ?? (() => new Date()), refresh: over.refresh ?? showOnSite };
}

export function handlerFor(kind: string, handlers: Record<string, ActionHandler> = ACTION_HANDLERS): ActionHandler {
  if (!Object.hasOwn(handlers, kind)) throw new ActionRefused('Unknown action', 400);
  return handlers[kind];
}

export function waitSeconds(network: NetworkId, handler: Pick<ActionHandler, 'waits'>): number {
  return network === 'mainnet' && handler.waits ? MAINNET_WAIT_SECONDS : 0;
}

/**
 * Queues an action the owner has just confirmed with a passkey for exactly this payload. The audit row comes first and
 * fails closed: when it cannot be written nothing is queued.
 */
export async function scheduleAction(
  network: NetworkId, kind: string, payload: Payload, actor: string, over: Partial<ActionDeps> = {},
): Promise<{ id: string; waitSeconds: number }> {
  const d = deps(network, over);
  const refusal = d.refusal(network);
  if (refusal) throw new ActionRefused(refusal, 503);
  const handler = handlerFor(kind, d.handlers);
  const id = randomUUID();
  const wait = waitSeconds(network, handler);
  await d.audit(network, actor, 'action_confirmed', { id, kind, payload, waitSeconds: wait });
  // A run that died would otherwise block its market for good.
  await sweepStale(network, d);
  const inserted = await d.store.insert({
    id, kind, payload, payloadHash: createHash('sha256').update(canonicalJson(payload)).digest('hex'), target: handler.target(payload), actor, waitSeconds: wait,
  });
  if (!inserted) throw new ActionRefused('Another action for this is already waiting or running. Cancel it or let it finish first.');
  return { id, waitSeconds: wait };
}

/** Stops a waiting action. Only the database decides whether the cancel or the run came first. */
export async function cancelAction(network: NetworkId, id: string, actor: string, over: Partial<ActionDeps> = {}): Promise<boolean> {
  const d = deps(network, over);
  const cancelled = await d.store.cancel(id);
  if (!cancelled) return false;
  // Written after the cancel on purpose: a broken audit log must never stop the owner from stopping an action.
  await d.audit(network, actor, 'action_cancelled', { id, kind: cancelled.kind });
  return true;
}

const text = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 300);

async function finish(network: NetworkId, d: ActionDeps, action: AdminAction, status: FinalStatus, message: string, txHash: string | null) {
  await d.store.finish(action.id, status, message);
  // The queue row already holds the result and the hash, so a failed audit write is reported, not turned into a retry.
  await d.audit(network, RUNNER, `action_${status}`, { id: action.id, kind: action.kind, message }, txHash)
    .catch((error) => console.error(`Console action ${action.id}: the result audit row failed:`, text(error)));
}

/** Closes runs that died. Their result is unknown, because a transaction may have been sent. */
async function sweepStale(network: NetworkId, d: ActionDeps): Promise<number> {
  const stale = await d.store.markStale(STALE_RUN_MINUTES);
  for (const action of stale) {
    await d.audit(network, RUNNER, 'action_unknown', { id: action.id, kind: action.kind, message: action.message }, action.txHash)
      .catch((error) => console.error(`Console action ${action.id}: the result audit row failed:`, text(error)));
  }
  return stale.length;
}

export type RunReport = { id: string; kind: string; status: FinalStatus; message: string; txHash: string | null };

/** Runs one due action, once. Null when it is not due, was cancelled or another run has it. */
export async function runAction(network: NetworkId, id: string, over: Partial<ActionDeps> = {}): Promise<RunReport | null> {
  const d = deps(network, over);
  if (d.refusal(network)) return null;
  const action = await d.store.claim(id);
  if (!action) return null;
  let txHash: string | null = null;
  let status: FinalStatus;
  let message: string;
  try {
    if (d.now().getTime() - Date.parse(action.runAfter) > MAX_LATE_MS) {
      throw new ActionRefused('Confirmed more than 6 hours before it could run. Confirm it again.');
    }
    const outcome = await handlerFor(action.kind, d.handlers).run(network, action.payload, async (hash) => {
      txHash = hash;
      await d.store.setTx(id, hash);
    });
    ({ status, message } = outcome);
  } catch (error) {
    // With a hash the transaction is out there, whatever went wrong afterwards.
    status = txHash ? 'unknown' : 'failed';
    message = text(error);
  }
  await finish(network, d, action, status, message, txHash);
  // The result is stored by now, so nothing the refresh does can change it or leave the action running.
  const market = action.kind.startsWith('market.') ? action.payload.market : null;
  const site = txHash && typeof market === 'string'
    ? ` ${await d.refresh(network, market, txHash).catch(() => 'The public pages could not be updated: press Update site.')}` : '';
  return { id, kind: action.kind, status, message: `${message}${site}`, txHash };
}

/**
 * The owner starts a waiting action whose wait is over. The passkey already confirmed exactly this action; the database still decides whether it is due. Null when it is not.
 */
export async function runNow(network: NetworkId, id: string, actor: string, over: Partial<ActionDeps> = {}): Promise<RunReport | null> {
  await deps(network, over).audit(network, actor, 'action_run_now', { id });
  return runAction(network, id, over);
}

/** The console-actions route starts no new action after this, so one that starts last still has 90 s of the 120 s function (see mainnet-creation.ts). */
export const RUN_BUDGET_MS = 30_000;

/** The console-actions route's work: close runs that died, then run what is due. Stops starting new ones after `budgetMs`. */
export async function runDueActions(
  network: NetworkId, options: { limit?: number; budgetMs?: number } = {}, over: Partial<ActionDeps> = {},
): Promise<{ stale: number; ran: RunReport[] }> {
  const d = deps(network, over);
  const started = d.now().getTime();
  const stale = await sweepStale(network, d);
  const ran: RunReport[] = [];
  for (const id of await d.store.due(options.limit ?? 10)) {
    if (d.now().getTime() - started > (options.budgetMs ?? RUN_BUDGET_MS)) break;
    const report = await runAction(network, id, over);
    if (report) ran.push(report);
  }
  return { stale, ran };
}
