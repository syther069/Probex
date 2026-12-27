import { getSql } from '@/lib/db';
import { getNetwork, type NetworkId } from '@/lib/networks';

/**
 * The console's action queue, one table per network database (db/migrations/019_admin_actions.sql). Every transition is
 * one guarded update, so the database settles a race between cancel, the inline run and Run now: an action is claimed
 * at most once and never goes back to scheduled.
 */
export type ActionStatus = 'scheduled' | 'running' | 'done' | 'failed' | 'unknown' | 'cancelled';
export type FinalStatus = 'done' | 'failed' | 'unknown';

export type AdminAction = {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
  actor: string;
  status: ActionStatus;
  createdAt: string;
  runAfter: string;
  finishedAt: string | null;
  txHash: string | null;
  message: string | null;
};

export type NewAction = { id: string; kind: string; payload: Record<string, unknown>; payloadHash: string; target: string | null; actor: string; waitSeconds: number };

export type ActionStore = {
  /** False when another action for the same target is still waiting or running. */
  insert(action: NewAction): Promise<boolean>;
  /** Takes a due, waiting action. Null when it is not due, cancelled or already taken. */
  claim(id: string): Promise<AdminAction | null>;
  /** Ids of due actions, oldest first. */
  due(limit: number): Promise<string[]>;
  /** Cancels a waiting action. Null when it already started, finished or does not exist. */
  cancel(id: string): Promise<AdminAction | null>;
  setTx(id: string, txHash: string): Promise<void>;
  finish(id: string, status: FinalStatus, message: string): Promise<void>;
  /** Runs that started over `minutes` ago and never finished become unknown. They are never run again. */
  markStale(minutes: number): Promise<AdminAction[]>;
  recent(limit: number): Promise<AdminAction[]>;
};

type Row = Record<string, unknown>;
const isoOrNull = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

function toAction(r: Row): AdminAction {
  return {
    id: String(r.id), kind: String(r.kind), payload: (r.payload ?? {}) as Record<string, unknown>, actor: String(r.actor),
    status: r.status as ActionStatus, createdAt: isoOrNull(r.created_at) ?? '', runAfter: isoOrNull(r.run_after) ?? '',
    finishedAt: isoOrNull(r.finished_at), txHash: r.tx_hash ? String(r.tx_hash) : null, message: r.message ? String(r.message) : null,
  };
}

/** Migrations 018 and 019 are applied to this network's database. */
export async function actionTablesReady(network: NetworkId): Promise<boolean> {
  const rows = await getSql(network)`select to_regclass('admin_actions') is not null and to_regclass('admin_audit') is not null as ok`;
  return Boolean(rows[0]?.ok);
}

/**
 * The signed payloads of market creations that started in the last 24 hours and may have sent something: running, done or
 * unknown. A failed one sent nothing or reverted. The mainnet daily limits count from these.
 */
export async function creationPayloads(network: NetworkId): Promise<Record<string, unknown>[]> {
  const rows = await getSql(network)`select payload from admin_actions where chain_id = ${getNetwork(network).chainId}
    and kind in ('intent.approve', 'intent.publish', 'listing.open') and status in ('running', 'done', 'unknown') and started_at > now() - interval '24 hours'`;
  return rows.map((r) => (r.payload ?? {}) as Record<string, unknown>);
}

export function sqlActionStore(network: NetworkId): ActionStore {
  const sql = getSql(network);
  const chain = getNetwork(network).chainId;
  return {
    async insert(a) {
      const rows = await sql`insert into admin_actions (id, chain_id, kind, payload, payload_hash, target, actor, run_after)
        values (${a.id}, ${chain}, ${a.kind}, ${JSON.stringify(a.payload)}::jsonb, ${a.payloadHash}, ${a.target}, ${a.actor},
          now() + make_interval(secs => ${a.waitSeconds}))
        on conflict (chain_id, target) where target is not null and status in ('scheduled', 'running') do nothing
        returning id`;
      return rows.length > 0;
    },
    async claim(id) {
      const rows = await sql`update admin_actions set status = 'running', started_at = now()
        where id = ${id} and chain_id = ${chain} and status = 'scheduled' and run_after <= now() returning *`;
      return rows[0] ? toAction(rows[0]) : null;
    },
    async due(limit) {
      const rows = await sql`select id from admin_actions
        where chain_id = ${chain} and status = 'scheduled' and run_after <= now() order by run_after, id limit ${limit}`;
      return rows.map((r) => String(r.id));
    },
    async cancel(id) {
      const rows = await sql`update admin_actions set status = 'cancelled', finished_at = now()
        where id = ${id} and chain_id = ${chain} and status = 'scheduled' returning *`;
      return rows[0] ? toAction(rows[0]) : null;
    },
    async setTx(id, txHash) {
      await sql`update admin_actions set tx_hash = ${txHash} where id = ${id} and chain_id = ${chain}`;
    },
    async finish(id, status, message) {
      await sql`update admin_actions set status = ${status}, message = ${message.slice(0, 500)}, finished_at = now()
        where id = ${id} and chain_id = ${chain} and status = 'running'`;
    },
    async markStale(minutes) {
      const rows = await sql`update admin_actions set status = 'unknown', finished_at = now(),
          message = 'The run stopped before it finished. Check the market or the transaction before trying again.'
        where chain_id = ${chain} and status = 'running' and started_at < now() - make_interval(mins => ${minutes}) returning *`;
      return rows.map(toAction);
    },
    async recent(limit) {
      const rows = await sql`select * from admin_actions where chain_id = ${chain}
        order by (status in ('scheduled', 'running')) desc, created_at desc limit ${limit}`;
      return rows.map(toAction);
    },
  };
}
