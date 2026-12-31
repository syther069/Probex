import { unstable_cache } from 'next/cache';
import { buildAnalytics, type Analytics, type AnalyticsInput, type Score } from './analytics';
import { aiRecordOf } from './exchange/analytics';
import { mainnetForecasts } from './exchange/database';
import { exchangeMarkets } from './exchange/server';
import { getIndexedTotals } from './indexed-markets';
import { marketScope, type MarketScope } from './market-scope';
import type { NetworkId } from './networks';
import { networkClient } from './router-trades';
import { eventForecastsEnabled } from './signal-intelligence/flags';
import { v2IndexSyncIds } from './v2-indexer-helpers';

/** Read-only inputs of the public Analytics page: stored rows of one network, and the days of its trades from Arc. */

const EVENTS = ['Bought', 'Sold', 'Swap', 'LiquidityAdded', 'LiquidityRemoved', 'MarketCreatedV2_1', 'MarketCreatedV3',
  'OutcomeProposed', 'OutcomeDisputed', 'ResolutionDisputed', 'MarketResolved', 'MarketVoided'];
/** Arc's public RPC can stall. The page shows the totals without the chart rather than wait longer than this. */
const DAYS_TIMEOUT_MS = 4_000;

type Row = Record<string, unknown>;
type DayOf = (block: number) => Promise<string>;

const iso = (v: unknown) => new Date(v instanceof Date ? v : String(v)).toISOString();
const text = (v: unknown) => (v === null || v === undefined ? null : String(v));

/** A read the page can do without: null and a warning when it fails. */
async function optional<T>(what: string, read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    console.warn(`Analytics: ${what} could not be read:`, error instanceof Error ? error.message : String(error));
    return null;
  }
}

/** Blocks are in time order: when the first and the last of a run fall on one day, so do all between them. */
export async function daysOfBlocks(blocks: number[], dayOf: DayOf): Promise<Record<string, string>> {
  const sorted = [...new Set(blocks)].sort((a, b) => a - b);
  const days: Record<string, string> = {};
  const fill = async (from: number, to: number): Promise<void> => {
    const [first, last] = await Promise.all([from, to].map(async (i) => (days[sorted[i]] ??= await dayOf(sorted[i]))));
    if (first === last) for (let i = from; i <= to; i += 1) days[sorted[i]] = first;
    else if (to - from > 1) {
      const middle = (from + to) >> 1;
      await fill(from, middle);
      await fill(middle, to);
    }
  };
  if (sorted.length) await fill(0, sorted.length - 1);
  return days;
}

/** A block's time never changes, so each is read once per server. Not unstable_cache: it is skipped inside another one. */
const knownDays = new Map<string, string>();
const chainDay = (network: NetworkId): DayOf => async (block) => {
  const key = `${network}:${block}`;
  const known = knownDays.get(key);
  if (known) return known;
  const { timestamp } = await networkClient(network).getBlock({ blockNumber: BigInt(block) });
  const day = new Date(Number(timestamp) * 1000).toISOString().slice(0, 10);
  knownDays.set(key, day);
  return day;
};

function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export async function loadAnalyticsInput(scope: MarketScope, dayOf: DayOf = chainDay(scope.network)): Promise<AnalyticsInput> {
  const sql = scope.sql();
  const { chainId } = scope;
  if (scope.version === 'exchange') throw new Error('The analytics of the exchange are not built yet');
  const syncId = v2IndexSyncIds(BigInt(chainId))[scope.version];
  const [markets, events, sync, checks, forecasts, observed, olderPools] = await Promise.all([
    sql`
      select m.market_id, m.market_address, m.amm_address, m.yes_token_address, m.oracle_request_key, m.market_state, m.outcome,
        m.close_time, m.trading_cutoff, m.closed_early_at, m.liveness, i.question, i.category, i.analysis_json
      from markets_v2 m left join markets_index i on i.market_id = m.market_id and i.chain_id = ${chainId}
      where m.chain_id = ${chainId} and m.trading_cutoff is not null
      order by m.created_block desc, m.market_id`,
    sql`
      select event_name, contract_address, block_number, transaction_hash, payload from indexed_events_v2
      where chain_id = ${chainId} and canonical and event_name = any(${EVENTS})
      order by block_number, log_index`,
    sql`select last_block, updated_at from sync_state where id = ${syncId}`,
    // The same market is stored under two spellings of its address, so the newest check is taken per lower-case address.
    optional('money checks', sql`
      select distinct on (lower(r.market_address)) r.market_address, r.collateral_balance, r.collateral_liability, r.is_solvent, r.checked_block
      from market_reconciliation_v2 r
      where r.chain_id = ${chainId} and exists (select 1 from markets_v2 m
        where m.chain_id = r.chain_id and lower(m.market_address) = lower(r.market_address) and m.trading_cutoff is not null)
      order by lower(r.market_address), r.checked_block desc`),
    eventForecastsEnabled() ? optional('AI forecasts', sql`
      select s.market_id, s.agent_id, s.analysis->>'probability' as probability, s.analysis->>'confidence' as confidence,
        s.analysis->>'modelProvider' as model_provider, s.generated_at
      from ai_signals s join markets_v2 m on m.market_id = s.market_id
      where m.chain_id = ${chainId} and m.trading_cutoff is not null and s.agent_id not like 'baseline-%'`) : null,
    optional('settlement values', sql`
      select distinct on (o.market_id) o.market_id, o.provider, o.observed_value, o.observed_at
      from oracle_attempts o join markets_v2 m on m.market_id = o.market_id
      where m.chain_id = ${chainId} and m.trading_cutoff is not null and o.status = 'V2_PROPOSED' and o.observed_value is not null
      order by o.market_id, o.attempted_at desc`),
    scope.version === 'v3' ? null : optional('older pools', getIndexedTotals(chainId)),
  ]);

  const rows = (events as Row[]).map((r) => ({
    name: String(r.event_name), contract: String(r.contract_address).toLowerCase(), block: Number(r.block_number),
    tx: String(r.transaction_hash), payload: (r.payload ?? {}) as Row,
  }));
  const tradeBlocks = rows.filter((e) => e.name === 'Bought' || e.name === 'Sold').map((e) => e.block);

  return {
    indexed: sync[0] ? { block: Number(sync[0].last_block), at: iso(sync[0].updated_at) } : null,
    markets: (markets as Row[]).map((r) => ({
      marketId: String(r.market_id), marketAddress: String(r.market_address), ammAddress: String(r.amm_address), yesTokenAddress: String(r.yes_token_address),
      requestKey: text(r.oracle_request_key), state: String(r.market_state), outcome: text(r.outcome),
      closeTime: Number(r.close_time), tradingCutoff: Number(r.trading_cutoff), closedEarlyAt: Number(r.closed_early_at) || null, disputeSeconds: Number(r.liveness),
      question: text(r.question), category: text(r.category), analysis: r.analysis_json ?? null,
    })),
    events: rows,
    checks: checks && (checks as Row[]).map((r) => ({
      marketAddress: String(r.market_address), held: String(r.collateral_balance), owed: String(r.collateral_liability),
      solvent: r.is_solvent === true, block: Number(r.checked_block),
    })),
    forecasts: forecasts && (forecasts as Row[]).map((r) => ({
      marketId: String(r.market_id), agentId: String(r.agent_id), probability: Number(r.probability), confidence: Number(r.confidence),
      modelProvider: String(r.model_provider ?? ''), at: iso(r.generated_at),
    })),
    observed: ((observed ?? []) as Row[]).map((r) => ({
      marketId: String(r.market_id), provider: text(r.provider), value: String(r.observed_value), at: r.observed_at ? iso(r.observed_at) : null,
    })),
    tradeDays: await optional('the days of the trades', within(DAYS_TIMEOUT_MS, daysOfBlocks(tradeBlocks, dayOf))),
    olderPools,
  };
}

/** The minute is part of the key: a stale entry is otherwise served first, hours old after a quiet night. */
const forMinute = unstable_cache(
  async (network: NetworkId, minute: number): Promise<Analytics> => buildAnalytics(await loadAnalyticsInput(marketScope(network)), minute * 60),
  ['public-analytics-v1'], { revalidate: 60 },
);

/** The page's figures for one network, at most a minute old, and the time now. Throws when the index cannot be read. */
export async function getAnalytics(network: NetworkId): Promise<{ data: Analytics; now: number }> {
  const now = Math.floor(Date.now() / 1000);
  return { data: await forMinute(network, Math.floor(now / 60)), now };
}

/** The same for the exchange. It throws when a part cannot be read, so that a gap is not kept for a minute. */
const exchangeRecord = unstable_cache(async (_minute: number): Promise<Score> => {
  const markets = await exchangeMarkets();
  const forecasts = await mainnetForecasts(markets.filter((m) => m.status === 'final').map((m) => m.id));
  if (!forecasts) throw new Error('the forecasts could not be read');
  return aiRecordOf(markets, forecasts);
}, ['exchange-ai-record-v1'], { revalidate: 60 });

/** The AI record that every page shows. Null when it cannot be read: a page leaves it out rather than show another number. */
export async function getAiRecord(network: NetworkId): Promise<Score | null> {
  const read = marketScope(network).version === 'exchange' ? exchangeRecord(Math.floor(Date.now() / 60_000)) : getAnalytics(network).then(({ data }) => data.record.ai);
  return read.catch((error) => {
    console.warn('AI record unavailable:', error instanceof Error ? error.message : String(error));
    return null;
  });
}
