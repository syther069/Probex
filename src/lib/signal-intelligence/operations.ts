import { randomUUID } from 'node:crypto';
import { getSql } from '@/lib/db';
import { generateMarketSignals } from './generation';
import { arcChain } from '@/lib/contracts';
import { eventForecastsEnabled } from './flags';

const MAX_ERROR_LENGTH = 240;
function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Unknown provider failure';
  return message.replace(/(bearer|key|token|secret)\s+[^\s]+/gi, '$1 [redacted]').slice(0, MAX_ERROR_LENGTH);
}

/**
 * Safety net for the indexers: open V2 and V2.1 markets that have a display row (markets_index, which the signal tables
 * reference) but no job yet. The indexer can see a market before the publisher writes that row, so it may have enqueued
 * nothing. Mirrored venue markets carry no ArcSignal forecast and are left out. Insert on conflict do nothing.
 */
export async function enqueueEventForecastJobs() {
  await getSql()`
    insert into signal_generation_jobs (market_id, status)
    select v.market_id, 'scheduled'
    from markets_v2 v join markets_index m on m.market_id = v.market_id and m.chain_id = ${arcChain.id}
    where v.chain_id = ${arcChain.id} and v.market_state = 'OPEN'
      -- trading_cutoff is a duration before close_time (V2.1); trading stops at close_time - trading_cutoff.
      and v.close_time::numeric - coalesce((to_jsonb(v.*) ->> 'trading_cutoff')::numeric, 0) > extract(epoch from now())
      and (to_jsonb(v.*) ->> 'closed_early_at') is null
      and not m.resolved and m.status = 'OPEN' and m.analysis_json::text not like '%"thesisSide"%'
    on conflict (market_id) do nothing`;
}

export async function generateScheduledSignals(options: { maxMarkets?: number; deadline?: number } = {}) {
  const maxMarkets = Math.max(1, Math.min(3, Math.floor(options.maxMarkets ?? 1)));
  const deadline = options.deadline ?? Date.now() + 240_000;
  if (eventForecastsEnabled()) await enqueueEventForecastJobs().catch((error) => console.warn('event forecast job backfill failed:', error));
  const leaseToken = randomUUID();
  const claimed = await getSql()`
    update signal_generation_jobs j set status = 'running', attempt_count = attempt_count + 1,
      last_attempt_at = now(), lease_token = ${leaseToken}, lease_expires_at = now() + interval '4 minutes', updated_at = now()
    where market_id in (
      -- Only jobs whose market is on the active chain. A job for another chain's market can never succeed here,
      -- and unscoped it would be re-claimed first forever (maxMarkets is 1), starving every other job.
      select sj.market_id from signal_generation_jobs sj
      left join markets_index m on m.market_id = sj.market_id and m.chain_id = ${arcChain.id}
      -- V2 and V2.1 markets are claimed too: their market lives in markets_v2 on the active chain.
      left join markets_v2 mv on mv.market_id = sj.market_id and mv.chain_id = ${arcChain.id}
      where (m.market_id is not null or mv.market_id is not null)
        and sj.next_attempt_at <= now()
        and (sj.status in ('scheduled', 'retrying') or (sj.status = 'running' and sj.lease_expires_at < now()))
      order by sj.next_attempt_at, sj.created_at
      for update of sj skip locked limit ${maxMarkets}
    )
    returning market_id, attempt_count
  `;
  const completed: string[] = [];
  const retrying: { marketId: string; error: string }[] = [];
  const skipped: string[] = [];
  for (const job of claimed) {
    const marketId = String(job.market_id);
    if (Date.now() + 10_000 >= deadline) break;
    try {
      const results = await generateMarketSignals(marketId);
      if (results.every(result => result.status === 'recorded' || result.status === 'already recorded')) {
        await getSql()`update signal_generation_jobs set status = 'complete', completed_at = now(), last_error = null,
          lease_token = null, lease_expires_at = null, updated_at = now()
          where market_id = ${marketId} and lease_token = ${leaseToken}`;
        completed.push(marketId);
      }
    } catch (error) {
      const message = safeError(error);
      const rows = await getSql()`update signal_generation_jobs j set
        status = case when m.resolved or m.status <> 'OPEN' or m.resolution_time <= extract(epoch from now())
          -- A V2 or V2.1 market that closed (or passed its trading cutoff) can never be forecast either.
          or exists (select 1 from markets_v2 mv where mv.market_id = j.market_id and mv.chain_id = ${arcChain.id}
            and (mv.market_state <> 'OPEN' or (to_jsonb(mv.*) ->> 'closed_early_at') is not null
              or mv.close_time::numeric - coalesce((to_jsonb(mv.*) ->> 'trading_cutoff')::numeric, 0) <= extract(epoch from now())))
          then 'skipped' else 'retrying' end,
        last_error = ${message}, next_attempt_at = now() + make_interval(secs => least(3600, 30 * power(2, least(j.attempt_count, 7)))::int),
        lease_token = null, lease_expires_at = null, updated_at = now()
        from markets_index m where j.market_id = ${marketId} and j.lease_token = ${leaseToken} and m.market_id = j.market_id and m.chain_id = ${arcChain.id}
        returning j.status`;
      if (rows.length === 0) {
        // The market is not on the active chain (or not indexed): retrying can never help, so release and skip it.
        await getSql()`update signal_generation_jobs set status = 'skipped', last_error = ${message},
          lease_token = null, lease_expires_at = null, updated_at = now()
          where market_id = ${marketId} and lease_token = ${leaseToken}`;
        skipped.push(marketId);
        continue;
      }
      if (rows[0]?.status === 'skipped') skipped.push(marketId);
      else retrying.push({ marketId, error: message });
    }
  }
  return { claimed: claimed.length, completed, retrying, skipped, maxMarkets };
}
