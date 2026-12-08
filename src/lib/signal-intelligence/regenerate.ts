/**
 * Re-run support for one market's AI forecast: count what a re-run would delete, and delete it safely.
 * Used by scripts/regenerate-event-forecast.mts. `sql` is the Neon tag from getSql (injected for tests).
 *
 * What references ai_signals (db/migrations 001 and 004, schema.ts):
 *  - signal_sources.signal_id and signal_scores.signal_id: deleted with the signal.
 *  - signal_anchor_leaves.signal_id: a signal in a Merkle root anchored on chain. Never deleted: the run is refused.
 *  - ai_signals.previous_signal_id: a signal outside the delete set pointing at one inside it also refuses the run.
 *  - signal_anchor_batches are untouched (only reachable through leaves, which refuse the run).
 * ai_signals and signal_sources have immutability triggers, so the delete disables them inside the transaction and
 * re-enables them before it commits. Any failure rolls the whole transaction back, triggers included.
 * Baseline signals (agent id baseline-%) are never deleted. Resolved scores are never deleted.
 */
import { arcChain } from '@/lib/contracts';
import type { getSql } from '@/lib/db';

type Sql = ReturnType<typeof getSql>;
type TxSql = Sql;

export type MarketPlan = {
  marketId: string;
  onActiveChain: boolean;
  signals: number;
  baselines: number;
  sources: number;
  scoresPending: number;
  scoresResolved: number;
  anchorLeaves: number;
  referencedByOthers: number;
  job: string | null;
  /** Reasons the run is refused for this market. Empty when it can proceed. */
  blockers: string[];
};

const n = (v: unknown) => Number(v ?? 0);

export async function planRegeneration(sql: Sql, marketIds: string[]): Promise<MarketPlan[]> {
  const plans: MarketPlan[] = [];
  for (const marketId of marketIds) {
    const [chain] = (await sql`select 1 as ok from markets_index where market_id = ${marketId} and chain_id = ${arcChain.id}`) as Record<string, unknown>[];
    const [counts] = (await sql`
      with s as (select id, agent_id from ai_signals where market_id = ${marketId})
      select
        (select count(*) from s where agent_id not like 'baseline-%') as signals,
        (select count(*) from s where agent_id like 'baseline-%') as baselines,
        (select count(*) from signal_sources x where x.signal_id in (select id from s where agent_id not like 'baseline-%')) as sources,
        (select count(*) from signal_scores r where r.status = 'pending' and r.signal_id in (select id from s where agent_id not like 'baseline-%')) as scores_pending,
        (select count(*) from signal_scores r where r.status <> 'pending' and r.signal_id in (select id from s where agent_id not like 'baseline-%')) as scores_resolved,
        (select count(*) from signal_anchor_leaves l where l.signal_id in (select id from s where agent_id not like 'baseline-%')) as anchor_leaves,
        (select count(*) from ai_signals o where o.previous_signal_id in (select id from s where agent_id not like 'baseline-%')
          and not (o.market_id = ${marketId} and o.agent_id not like 'baseline-%')) as referenced_by_others`) as Record<string, unknown>[];
    const [job] = (await sql`select status from signal_generation_jobs where market_id = ${marketId}`) as Record<string, unknown>[];
    const plan: MarketPlan = {
      marketId, onActiveChain: Boolean(chain), signals: n(counts.signals), baselines: n(counts.baselines), sources: n(counts.sources),
      scoresPending: n(counts.scores_pending), scoresResolved: n(counts.scores_resolved), anchorLeaves: n(counts.anchor_leaves),
      referencedByOthers: n(counts.referenced_by_others), job: job ? String(job.status) : null, blockers: [],
    };
    if (!plan.onActiveChain) plan.blockers.push('market is not on the active chain');
    if (plan.anchorLeaves > 0) plan.blockers.push(`${plan.anchorLeaves} signal(s) are anchored on chain`);
    if (plan.scoresResolved > 0) plan.blockers.push(`${plan.scoresResolved} signal(s) already have a resolved or non-pending score`);
    if (plan.referencedByOthers > 0) plan.blockers.push(`${plan.referencedByOthers} other signal(s) point at these as previous_signal_id`);
    plans.push(plan);
  }
  return plans;
}

/** Deletes the non-baseline signals (and their sources and scores) of the given markets in ONE transaction. */
export async function deleteSignalsForMarkets(sql: TxSql, marketIds: string[]): Promise<void> {
  const ids = marketIds;
  await sql.transaction([
    // Guard: a zero divisor aborts the whole transaction when anything must not be deleted.
    sql`select 1 / (case when
        exists (select 1 from signal_anchor_leaves l join ai_signals s on s.id = l.signal_id where s.market_id = any(${ids}) and s.agent_id not like 'baseline-%')
        or exists (select 1 from signal_scores r join ai_signals s on s.id = r.signal_id where s.market_id = any(${ids}) and s.agent_id not like 'baseline-%' and r.status <> 'pending')
        or exists (select 1 from ai_signals o join ai_signals s on s.id = o.previous_signal_id
          where s.market_id = any(${ids}) and s.agent_id not like 'baseline-%' and not (o.market_id = any(${ids}) and o.agent_id not like 'baseline-%'))
        or exists (select 1 from unnest(${ids}::text[]) as m(id) where not exists (select 1 from markets_index x where x.market_id = m.id and x.chain_id = ${arcChain.id}))
      then 0 else 1 end) as safe`,
    sql`alter table signal_sources disable trigger signal_sources_immutable`,
    sql`alter table ai_signals disable trigger ai_signals_immutable`,
    sql`delete from signal_sources where signal_id in (select id from ai_signals where market_id = any(${ids}) and agent_id not like 'baseline-%')`,
    sql`delete from signal_scores where signal_id in (select id from ai_signals where market_id = any(${ids}) and agent_id not like 'baseline-%')`,
    sql`delete from ai_signals where market_id = any(${ids}) and agent_id not like 'baseline-%'`,
    sql`alter table ai_signals enable trigger ai_signals_immutable`,
    sql`alter table signal_sources enable trigger signal_sources_immutable`,
  ]);
}
