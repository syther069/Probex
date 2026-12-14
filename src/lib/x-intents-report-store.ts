import { usageLedgerReady } from '@/lib/ai-usage-store';
import { getSql } from '@/lib/db';
import type { ReportInput, ReportIntent, ReportRun, ReportMarket, ReportSpend, TradeEvent } from '@/lib/x-intents-report';

/** Read-only inputs for the X Intents performance report: one network, intents and runs created in the window. */

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === 'string' && v ? new Date(v).toISOString() : null);
const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

export async function loadReportInput(chainId: number, testnet: boolean, windowDays: number, now: Date = new Date()): Promise<ReportInput> {
  const sql = getSql();
  const since = new Date(now.getTime() - windowDays * 86_400_000).toISOString();

  const intentRows = await sql`
    select id, status, category, kind, grp, question, created_at, decided_at,
      coalesce(evidence ? 'editedAt', false) as edited, evidence->'quality'->>'decision' as quality_decision, published_market_id, error
    from x_intents where chain_id = ${chainId} and created_at >= ${since} order by created_at`;
  const intents: ReportIntent[] = intentRows.map((r) => ({
    id: String(r.id), status: String(r.status), category: String(r.category), kind: String(r.kind), grp: String(r.grp),
    question: String(r.question), createdAt: iso(r.created_at) ?? '', decidedAt: iso(r.decided_at), edited: r.edited === true,
    qualityDecision: str(r.quality_decision), publishedMarketId: str(r.published_market_id), error: str(r.error),
  }));

  const runRows = await sql`
    select started_at, drafted, grok_calls, rejected, errors from x_intents_runs
    where chain_id = ${chainId} and started_at >= ${since} order by started_at`;
  const runs: ReportRun[] = runRows.map((r) => ({
    startedAt: iso(r.started_at) ?? '', drafted: num(r.drafted), grokCalls: num(r.grok_calls),
    rejected: Array.isArray(r.rejected) ? r.rejected : [],
    errors: Array.isArray(r.errors) ? r.errors.filter((e: unknown): e is string => typeof e === 'string') : [],
  }));

  const indexRows = await sql`select max(created_at) as at from v2_index_checkpoints where chain_id = ${chainId}`;
  const indexUpdatedAt = iso(indexRows[0]?.at);

  const ids = [...new Set(intents.filter((i) => i.status === 'published' && i.publishedMarketId).map((i) => (i.publishedMarketId as string).toLowerCase()))];
  let markets: ReportMarket[] = [];
  if (ids.length) {
    const rows = await sql`
      select market_id, market_address, market_state, oracle_state, outcome from markets_v2
      where chain_id = ${chainId} and lower(market_id) = any(${ids})`;
    markets = rows.map((r) => ({
      marketId: String(r.market_id), marketAddress: String(r.market_address), marketState: String(r.market_state),
      oracleState: String(r.oracle_state), outcome: str(r.outcome),
    }));
  }

  // null = the index holds no trade events on this network at all, so a zero would mean "not indexed", not "no trades".
  const anyRows = await sql`
    select exists(select 1 from indexed_events_v2 where chain_id = ${chainId} and canonical and event_name in ('Bought', 'Sold')) as any`;
  let trades: TradeEvent[] | null = anyRows[0]?.any === true ? [] : null;
  const addresses = markets.map((m) => m.marketAddress.toLowerCase());
  if (trades && addresses.length) {
    const rows = await sql`
      select event_name, payload from indexed_events_v2
      where chain_id = ${chainId} and canonical and event_name in ('Bought', 'Sold') and lower(payload->>'market') = any(${addresses})
      order by block_number, log_index`;
    trades = rows.map((r) => ({ eventName: String(r.event_name), payload: r.payload }));
  }

  let spend: ReportSpend | null = null;
  if (await usageLedgerReady()) {
    const rows = await sql`
      select coalesce(sum(cost_usd), 0) as usd, count(*) as attempts,
        count(*) filter (where cost_source = 'unknown') as unknown, count(*) filter (where cost_source = 'billed') as billed
      from ai_usage where kind = 'attempt' and feature like 'x-intents.%' and chain_id = ${chainId} and created_at >= ${since}`;
    const r = rows[0] ?? {};
    spend = { usd: num(r.usd), attempts: num(r.attempts), unknownAttempts: num(r.unknown), billedAttempts: num(r.billed) };
  }

  return { chainId, testnet, windowDays, generatedAt: now.toISOString(), intents, runs, markets, trades, indexUpdatedAt, spend };
}
