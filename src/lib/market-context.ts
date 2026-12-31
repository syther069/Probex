/**
 * Shared market context loader for the AI forecast pipeline and the Grok research chat.
 *
 * `loadMarketContext(marketId)` answers "what is this market?" for every market on the active chain
 * (`arcChain.id`), whichever table it lives in:
 *  - v1: `markets_index` row with a numeric id (question, category, resolution_time, analysis_json).
 *  - v2 / v2_1: `markets_v2` row (bytes32 id) via `getV2Market`. The question and category come from the
 *    `markets_index` display row the publisher writes (the same row the market page reads). For X Intents markets the
 *    rule, settlement source and "if unclear" text come from the `x_intents` row whose `published_market_id` is the
 *    market id, falling back to the `xIntent` block of `analysis_json` (`parseXIntentDisplay`).
 *  - V2 and V2.1 share protocol version 2 on chain, so V2.1 is told apart by a non-null `trading_cutoff`.
 *
 * Returns null when the market is unknown on this chain or has no question text. Prices: `marketYesPrice` is always
 * null for now, because the AMM reserves are only readable over RPC and this loader stays DB-only; callers that need
 * the price must read the reserves themselves. Never throws for a missing `x_intents` table.
 */
import { getSql } from '@/lib/db';
import { arcChain } from '@/lib/contracts';
import { buildScope } from '@/lib/market-scope';
import { getV2Market } from '@/lib/v2-repository';
import { parseXIntentDisplay, safeHttpUrl } from '@/lib/x-intent-display';

/** `exchange`: a mainnet market, whose words come from the exchange server (exchange/forecast.ts) and not from a table. */
export type MarketGeneration = 'v1' | 'v2' | 'v2_1' | 'exchange';

export type MarketContext = {
  marketId: string;
  generation: MarketGeneration;
  question: string;
  category: string;
  /** Unix seconds when the market closes. */
  closesAt: number;
  /** Unix seconds when trading stops (V2.1 only: closeTime minus the on-chain cutoff duration), else null. */
  tradingCutoff: number | null;
  /** Not closed, not resolved, and before closesAt. */
  isOpen: boolean;
  /** How the market settles, as written on the market. */
  rules: string | null;
  sourceName: string | null;
  /** http(s) only, via `safeHttpUrl`. */
  sourceUrl: string | null;
  /** What happens when the outcome is unclear (X Intents markets). */
  ifUnclear: string | null;
  /** YES price 0..1 from AMM reserves. Always null today: needs an RPC read (see file header). */
  marketYesPrice: number | null;
  /** Median of the AI agents' YES probabilities (each agent's latest signal; baseline agents excluded), or null. */
  aiMedian: number | null;
};

type Row = Record<string, unknown>;

const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const CATEGORY_BY_ID: Record<number, string> = { 1: 'CRYPTO', 2: 'SPORTS', 3: 'POLITICS', 4: 'TECHNOLOGY', 5: 'ECONOMICS', 6: 'CULTURE' };
const CLOSED_STATUSES = new Set(['RESOLVED', 'VOIDED', 'CANCELLED', 'PENDING_RESOLUTION', 'CLOSED']);

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

async function aiMedianFor(marketId: string): Promise<number | null> {
  const [median] = await getSql()`
    select percentile_cont(0.5) within group (order by p) as m
    from (select distinct on (agent_id) (analysis->>'probability')::double precision as p
      from ai_signals where market_id = ${marketId} and agent_id not like 'baseline-%'
      order by agent_id, generated_at desc, id desc) latest`;
  return median?.m === null || median?.m === undefined ? null : Number(median.m);
}

/** The intent row published as this market, or null (also when migration 014 is not applied). */
async function intentRowFor(marketId: string): Promise<Row | null> {
  try {
    const rows = await getSql()`
      select question, rule, if_unclear, deadline, deadline_time, source_name, source_url, category from x_intents
      where chain_id = ${arcChain.id} and published_market_id = ${marketId} limit 1`;
    return (rows[0] as Row | undefined) ?? null;
  } catch (error) {
    if ((error as { code?: string })?.code !== '42P01') console.warn('market-context: x_intents read failed:', error);
    return null;
  }
}

export async function loadMarketContext(marketId: string): Promise<MarketContext | null> {
  const v2 = BYTES32.test(marketId) ? await getV2Market(buildScope(), marketId) : null;
  const id = v2?.marketId ?? marketId;
  const [indexRows, intent] = await Promise.all([
    getSql()`select * from markets_index where market_id = ${id} and chain_id = ${arcChain.id}`,
    v2 ? intentRowFor(id) : Promise.resolve(null),
  ]);
  const index = indexRows[0] as Row | undefined;
  if (!v2 && !index) return null;

  const analysis = asObject(index?.analysis_json);
  const display = v2 ? parseXIntentDisplay(analysis) : null;
  const now = Math.floor(Date.now() / 1000);

  const question = text(intent?.question) ?? text(index?.question);
  if (!question) return null;
  const aiMedian = await aiMedianFor(id);

  if (!v2) {
    const closesAt = Number(index!.resolution_time);
    const status = text(index!.status)?.toUpperCase();
    return {
      marketId: id, generation: 'v1', question, category: String(index!.category), closesAt, tradingCutoff: null,
      isOpen: now < closesAt && index!.resolved !== true && !(status && CLOSED_STATUSES.has(status)),
      rules: text(analysis.resolutionCriteria), sourceName: null, sourceUrl: null, ifUnclear: null,
      marketYesPrice: null, aiMedian,
    };
  }

  // markets_v2.trading_cutoff is a duration in seconds before closeTime (see tradingStatus in v2_1-trade.ts).
  const tradingCutoff = v2.tradingCutoff === null || v2.tradingCutoff === undefined ? null : v2.closeTime - v2.tradingCutoff;
  return {
    marketId: id,
    generation: tradingCutoff !== null ? 'v2_1' : 'v2',
    question,
    category: (text(intent?.category) ?? text(index?.category) ?? CATEGORY_BY_ID[v2.categoryId] ?? 'CRYPTO').toUpperCase(),
    closesAt: v2.closeTime,
    tradingCutoff,
    isOpen: v2.marketState === 'OPEN' && !v2.closedEarlyAt && now < (tradingCutoff ?? v2.closeTime),
    rules: text(intent?.rule) ?? display?.rule ?? text(analysis.resolutionCriteria),
    sourceName: text(intent?.source_name) ?? display?.sourceName ?? null,
    sourceUrl: safeHttpUrl(intent?.source_url) ?? display?.sourceUrl ?? null,
    ifUnclear: text(intent?.if_unclear) ?? display?.ifUnclear ?? null,
    marketYesPrice: null,
    aiMedian,
  };
}
