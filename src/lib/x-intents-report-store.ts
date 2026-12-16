import { usageLedgerReady } from '@/lib/ai-usage-store';
import { getSql } from '@/lib/db';
import type { ReportInput, ReportIntent, ReportRun, ReportMarket, ReportSpend, TradeEvent } from '@/lib/x-intents-report';
import type { ResearchState } from '@/lib/x-intents-research';

/** Read-only inputs for the X Intents performance report: one network, intents and runs created in the window. */

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === 'string' && v ? new Date(v).toISOString() : null);
const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

export async function loadReportInput(chainId: number, testnet: boolean, windowDays: number, now: Date = new Date()): Promise<ReportInput> {
  const sql = getSql();
  const since = new Date(now.getTime() - windowDays * 86_400_000).toISOString();

  const intentRows = await sql`
    select id, status, category, question, created_at, decided_at,
      coalesce(evidence ? 'editedAt', false) as edited, published_market_id, error,
      evidence->>'scanRunId' as scan_run_id, evidence->'research' as research
    from x_intents where chain_id = ${chainId} and created_at >= ${since} order by created_at`;
  const intents: ReportIntent[] = intentRows.map((r) => ({
    id: String(r.id), status: String(r.status), category: String(r.category),
    question: String(r.question), createdAt: iso(r.created_at) ?? '', decidedAt: iso(r.decided_at), edited: r.edited === true,
    publishedMarketId: str(r.published_market_id), error: str(r.error),
    scanRunId: str(r.scan_run_id),
    research: r.research && typeof r.research === 'object' ? r.research as ResearchState : null,
  }));

  const runRows = await sql`
    select id, started_at, finished_at, drafted, grok_calls, rejected, errors from x_intents_runs
    where chain_id = ${chainId} and id not like 'day:%' and started_at >= ${since} order by started_at`;
  const runs: ReportRun[] = runRows.map((r) => ({
    id: String(r.id), startedAt: iso(r.started_at) ?? '', finishedAt: iso(r.finished_at), drafted: num(r.drafted), grokCalls: num(r.grok_calls),
    rejected: Array.isArray(r.rejected) ? r.rejected : [],
    errors: Array.isArray(r.errors) ? r.errors.filter((e: unknown): e is string => typeof e === 'string') : [],
  }));

  const indexRows = await sql`select max(created_at) as at from v2_index_checkpoints where chain_id = ${chainId}`;
  const indexUpdatedAt = iso(indexRows[0]?.at);

  const ids = [...new Set(intents.filter((i) => i.status === 'published' && i.publishedMarketId).map((i) => (i.publishedMarketId as string).toLowerCase()))];
  let markets: ReportMarket[] = [];
  if (ids.length) {
    const rows = await sql`
      select market_id, market_address, amm_address, yes_token_address, market_state, oracle_state, outcome from markets_v2
      where chain_id = ${chainId} and lower(market_id) = any(${ids})`;
    markets = rows.map((r) => ({
      marketId: String(r.market_id), marketAddress: String(r.market_address), ammAddress: String(r.amm_address),
      yesTokenAddress: String(r.yes_token_address), marketState: String(r.market_state),
      oracleState: String(r.oracle_state), outcome: str(r.outcome),
    }));
  }

  const amms = markets.map((m) => m.ammAddress.toLowerCase());
  let swaps: TradeEvent[] = [];
  if (amms.length) {
    const rows = await sql`
      select event_name, contract_address, payload from indexed_events_v2
      where chain_id = ${chainId} and canonical and event_name = 'Swap' and lower(contract_address) = any(${amms})
      order by block_number, log_index`;
    swaps = rows.map((r) => ({ eventName: String(r.event_name), contractAddress: String(r.contract_address), payload: r.payload }));
  }

  // null = the index holds no router events on this network at all (index-v2_1 stores them, but runs only where V2.1 is enabled), so
  // volume and traders are unknown rather than zero.
  const anyRows = await sql`
    select exists(select 1 from indexed_events_v2 where chain_id = ${chainId} and canonical and event_name in ('Bought', 'Sold')) as any`;
  let routerTrades: TradeEvent[] | null = anyRows[0]?.any === true ? [] : null;
  const addresses = markets.map((m) => m.marketAddress.toLowerCase());
  if (routerTrades && addresses.length) {
    const rows = await sql`
      select event_name, contract_address, payload from indexed_events_v2
      where chain_id = ${chainId} and canonical and event_name in ('Bought', 'Sold') and lower(payload->>'market') = any(${addresses})
      order by block_number, log_index`;
    routerTrades = rows.map((r) => ({ eventName: String(r.event_name), contractAddress: String(r.contract_address), payload: r.payload }));
  }

  let spend: ReportSpend | null = null;
  if (await usageLedgerReady()) {
    const rows = await sql`
      select coalesce(sum(cost_usd) filter (where created_at >= ${since}), 0) as usd,
        count(*) filter (where created_at >= ${since}) as attempts,
        count(*) filter (where created_at >= ${since} and cost_source = 'unknown') as unknown,
        count(*) filter (where created_at >= ${since} and cost_source = 'billed') as billed,
        count(*) filter (where created_at >= ${since} and outcome is distinct from 'ok') as failed,
        min(created_at) as first_at
      from ai_usage where kind = 'attempt' and feature like 'x-intents.%' and chain_id = ${chainId}`;
    const r = rows[0] ?? {};
    spend = {
      usd: num(r.usd), attempts: num(r.attempts), unknownAttempts: num(r.unknown), billedAttempts: num(r.billed),
      failedAttempts: num(r.failed), firstAt: iso(r.first_at),
    };
  }

  return { chainId, testnet, windowDays, generatedAt: now.toISOString(), intents, runs, markets, swaps, routerTrades, indexUpdatedAt, spend };
}
