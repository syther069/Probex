import { randomUUID } from 'node:crypto';
import { getSql } from '@/lib/db';
import { generateMarketSignals } from './generation';
import { arcChain } from '@/lib/contracts';
import { eventForecastsEnabled, refreshSettings } from './flags';
import { activeAgentStyles, expectedSignalCount } from './agents';

const MAX_ERROR_LENGTH = 240;
function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Unknown provider failure';
  return message.replace(/(bearer|key|token|secret)\s+[^\s]+/gi, '$1 [redacted]').slice(0, MAX_ERROR_LENGTH);
}

/**
 * Safety net for the indexers: open V2 and V2.1 markets that have a display row (markets_index, which the signal tables
 * reference) but no job yet. The indexer can see a market before the publisher writes that row, so it may have enqueued
 * nothing. Mirrored venue markets carry no ArcSignal forecast and are left out (the same rule as isMirroredVenueAnalysis in
 * market-display.ts: a venue `source` other than 'x-intent', or a thesisSide). Insert on conflict do nothing.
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
      and not m.resolved and m.status = 'OPEN' and coalesce(nullif(m.analysis_json->>'source', ''), 'x-intent') = 'x-intent' and nullif(m.analysis_json->>'thesisSide', '') is null
    on conflict (market_id) do nothing`;
}

/** Seconds before the trading cutoff after which a market is no longer refreshed (a new brief must still be useful). */
const REFRESH_MIN_LEAD_SECONDS = 7200;

/**
 * Claims at most ONE market whose event forecast is due for a refresh, with the job row's lease (status stays 'complete',
 * so the normal claim never sees it). Eligible (signal revisions):
 *  - an open V2 or V2.1 market, before its trading cutoff, with a complete first forecast built on an evidence brief;
 *  - either an unfinished refresh (some agents have more revisions than others: finish it at any time before the cutoff),
 *    or a new one: newest signal at least `hours` old, more than 2 hours before the trading cutoff, and fewer than
 *    `maxRefreshes` revisions so far;
 *  - not backed off after a failure (next_attempt_at) and not leased by another run.
 */
async function claimRefreshMarket(hours: number, maxRefreshes: number, leaseToken: string): Promise<string | null> {
  const styleIds = activeAgentStyles().map((style) => style.id);
  const claimed = await getSql()`
    -- signal revisions: the one market due for a refreshed forecast
    update signal_generation_jobs j set lease_token = ${leaseToken}, lease_expires_at = now() + interval '4 minutes',
      last_attempt_at = now(), updated_at = now()
    where j.market_id = (
      select sj.market_id from signal_generation_jobs sj
      join markets_index m on m.market_id = sj.market_id and m.chain_id = ${arcChain.id}
      join markets_v2 v on v.market_id = sj.market_id and v.chain_id = ${arcChain.id}
      -- Depth only over the agents a refresh will revise: the active styles, and per style the agent with the newest
      -- signal (generation matches by '<style>-' prefix and takes the newest). An inactive agent never gets revisions,
      -- so counting it would make every refresh look unfinished and re-claim the market on every run.
      join lateral (
        select count(*)::int as agents, min(depth) as min_depth, max(depth) as max_depth, max(last_at) as last_at
        from (select distinct on (style) style, depth, last_at from (
          select regexp_replace(a.agent_id, '-[0-9a-f]{16}$', '') as style, count(*) - 1 as depth, max(a.generated_at) as last_at
          from ai_signals a where a.market_id = sj.market_id and a.agent_id not like 'baseline-%' group by a.agent_id) per_agent
          where style = any(${styleIds}::text[])
          order by style, last_at desc) per_style
      ) g on true
      where sj.status = 'complete' and sj.next_attempt_at <= now()
        and (sj.lease_token is null or sj.lease_expires_at < now())
        and v.market_state = 'OPEN' and (to_jsonb(v.*) ->> 'closed_early_at') is null
        and not m.resolved and m.status = 'OPEN' and coalesce(nullif(m.analysis_json->>'source', ''), 'x-intent') = 'x-intent' and nullif(m.analysis_json->>'thesisSide', '') is null
        and v.close_time::numeric - coalesce((to_jsonb(v.*) ->> 'trading_cutoff')::numeric, 0) > extract(epoch from now())
        and g.agents >= ${expectedSignalCount()}
        and exists (select 1 from ai_signals e where e.market_id = sj.market_id and e.agent_id not like 'baseline-%'
          and (e.analysis -> 'snapshot' ->> 'kind' = 'event-evidence' or e.analysis -> 'snapshot' -> 'data' ->> 'kind' = 'event-evidence'))
        and ((g.max_depth > g.min_depth and g.max_depth <= ${maxRefreshes})
          or (g.max_depth < ${maxRefreshes}
            and g.last_at < now() - ${hours}::numeric * interval '1 hour'
            and v.close_time::numeric - coalesce((to_jsonb(v.*) ->> 'trading_cutoff')::numeric, 0) - extract(epoch from now()) > ${REFRESH_MIN_LEAD_SECONDS}))
      order by g.last_at limit 1
      for update of sj skip locked
    )
    returning j.market_id`;
  return claimed[0] ? String(claimed[0].market_id) : null;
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
  const refreshed: string[] = [];
  const refreshFailed: { marketId: string; error: string }[] = [];
  const refresh = refreshSettings();
  // After the normal jobs, only with time left, and at most one market per run.
  if (refresh && Date.now() + 60_000 < deadline) {
    const refreshToken = randomUUID();
    const marketId = await claimRefreshMarket(refresh.hours, refresh.maxRefreshes, refreshToken).catch((error) => {
      console.warn('event forecast refresh claim failed:', error);
      return null;
    });
    if (marketId) {
      try {
        const results = await generateMarketSignals(marketId, { revision: true });
        if (!results.every(result => result.status === 'recorded' || result.status === 'already recorded')) throw new Error('Refresh incomplete');
        // The next refresh waits the full interval, whatever the eligibility query thinks: at most one paid search per
        // market per interval.
        await getSql()`update signal_generation_jobs set last_error = null, next_attempt_at = now() + ${refresh.hours}::numeric * interval '1 hour',
          lease_token = null, lease_expires_at = null, updated_at = now()
          where market_id = ${marketId} and lease_token = ${refreshToken} and status = 'complete'`;
        refreshed.push(marketId);
      } catch (error) {
        const message = safeError(error);
        // Back off an hour: a failed refresh must not spend a paid search on every cron run. A half refresh stays
        // on the stored brief and is finished by the next attempt.
        await getSql()`update signal_generation_jobs set last_error = ${message}, next_attempt_at = now() + interval '1 hour',
          lease_token = null, lease_expires_at = null, updated_at = now()
          where market_id = ${marketId} and lease_token = ${refreshToken} and status = 'complete'`;
        refreshFailed.push({ marketId, error: message });
      }
    }
  }
  return { claimed: claimed.length, completed, retrying, skipped, maxMarkets, refreshed, refreshFailed };
}
