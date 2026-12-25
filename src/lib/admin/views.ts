import { getSql } from '@/lib/db';
import { getNetwork, isNetworkId, type NetworkId } from '@/lib/networks';
import { networkEnv } from '@/lib/networks-server';

/**
 * Read-only data for the owner console views (mainnet plan 6.7, PR 8). Every query is scoped to one network's
 * database and chain id, counts only canonical indexed events, and returns at most PAGE_SIZE rows. USDC amounts stay
 * raw 6-decimal integers as decimal strings (never floats).
 *
 * Trades are the V2.1 router's Bought and Sold events. The trader is the token recipient of a buy and the seller of a
 * sale, as in the portfolio's cost basis (src/lib/v2_1-portfolio.ts). Times are when the indexer stored the event.
 * Users are wallet addresses seen in trades or outcome token transfers: shared accounts and profiles arrive with
 * PR 5, so there is no account id, username or sign-up date yet.
 */
export const PAGE_SIZE = 100;
const MAX_PAGE = 1000;

const ADDRESS = /^0x[0-9a-f]{40}$/;
const HEX_PREFIX = /^(0x)?[0-9a-f]{1,40}$/;
const MARKET_STATES = ['OPEN', 'CLOSED', 'RESOLVED', 'VOIDED'] as const;
export type MarketState = (typeof MARKET_STATES)[number];

/** The network's database is configured (DATABASE_URL_MAINNET, or the testnet one). Mainnet has none until PR 4's setup. */
export function networkDatabaseReady(network: NetworkId): boolean {
  return Boolean(networkEnv('DATABASE_URL', network));
}

/** A migration that is not applied is a fact to show, not an error to log. */
export async function tableExists(network: NetworkId, table: string): Promise<boolean> {
  const [row] = await getSql(network)`select to_regclass(${table}) is not null as ok`;
  return Boolean(row?.ok);
}

type Search = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined): string => (Array.isArray(value) ? value[0] ?? '' : value ?? '').trim();

/** `?net=` picks the network; anything else gives the build network. */
export function consoleNetwork(search: Search, fallback: NetworkId): NetworkId {
  const value = one(search.net).toLowerCase();
  return isNetworkId(value) ? value : fallback;
}

/** 1-based page from `?page=`, clamped to 1..1000. */
export function pageParam(search: Search): number {
  const n = Number.parseInt(one(search.page), 10);
  return Number.isFinite(n) ? Math.min(MAX_PAGE, Math.max(1, n)) : 1;
}

/** A full lower-case address, or null. */
export function addressParam(value: string | string[] | undefined): string | null {
  const v = one(value).toLowerCase();
  return ADDRESS.test(v) ? v : null;
}

/** An address prefix for search (hex only, so it never carries LIKE wildcards), or null. */
export function addressSearch(value: string | string[] | undefined): string | null {
  const v = one(value).toLowerCase();
  if (!HEX_PREFIX.test(v)) return null;
  return v.startsWith('0x') ? v : `0x${v}`;
}

/** A USDC amount typed as "12.5" into raw 6-decimal units, or null. */
export function usdcParam(value: string | string[] | undefined): bigint | null {
  const match = /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(one(value));
  if (!match) return null;
  return BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0') || '0');
}

const chainOf = (network: NetworkId) => BigInt(getNetwork(network).chainId);
const offsetOf = (page: number) => (Math.min(MAX_PAGE, Math.max(1, page)) - 1) * PAGE_SIZE;
const text = (v: unknown) => (v === null || v === undefined ? '0' : String(v));
const textOrNull = (v: unknown) => (v === null || v === undefined ? null : String(v));
const int = (v: unknown) => Number(v ?? 0) || 0;
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

type Row = Record<string, unknown>;

export type Overview = {
  markets: { version: number; state: string; count: number }[];
  openInterestRaw: string;
  trades: { total: number; day: number; week: number };
  traders: { total: number; day: number; week: number };
  volumeRaw: { total: string; day: string; week: string };
  lastIndexedAt: string | null;
  insolventMarkets: number;
};

export async function getOverview(network: NetworkId): Promise<Overview> {
  const sql = getSql(network);
  const chain = chainOf(network);
  const [markets, trades, index, solvency] = await Promise.all([
    sql`select protocol_version, market_state, count(*)::int as count,
          coalesce(sum(collateral_liability) filter (where market_state in ('OPEN', 'CLOSED')), 0)::text as open_interest
        from markets_v2 where chain_id = ${chain}
        group by protocol_version, market_state order by protocol_version, market_state`,
    sql`with t as (
          select created_at,
            case when event_name = 'Bought' then lower(payload->>'recipient') else lower(payload->>'seller') end as trader,
            case when event_name = 'Bought' then (payload->>'usdcIn')::numeric else (payload->>'usdcOut')::numeric end as usdc
          from indexed_events_v2
          where chain_id = ${chain} and canonical and event_name in ('Bought', 'Sold'))
        select count(*)::int as trades,
          count(*) filter (where created_at >= now() - interval '1 day')::int as trades_day,
          count(*) filter (where created_at >= now() - interval '7 days')::int as trades_week,
          count(distinct trader)::int as traders,
          count(distinct trader) filter (where created_at >= now() - interval '1 day')::int as traders_day,
          count(distinct trader) filter (where created_at >= now() - interval '7 days')::int as traders_week,
          coalesce(sum(usdc), 0)::text as volume,
          coalesce(sum(usdc) filter (where created_at >= now() - interval '1 day'), 0)::text as volume_day,
          coalesce(sum(usdc) filter (where created_at >= now() - interval '7 days'), 0)::text as volume_week
        from t`,
    sql`select max(created_at) as at from v2_index_checkpoints where chain_id = ${chain}`,
    sql`select count(*)::int as insolvent from (
          select distinct on (market_address) is_solvent from market_reconciliation_v2
          where chain_id = ${chain} order by market_address, checked_block desc) latest
        where not is_solvent`,
  ]);
  const t = (trades[0] ?? {}) as Row;
  let openInterest = 0n;
  for (const row of markets as Row[]) openInterest += BigInt(text(row.open_interest));
  return {
    markets: (markets as Row[]).map((r) => ({ version: int(r.protocol_version), state: String(r.market_state), count: int(r.count) })),
    openInterestRaw: openInterest.toString(),
    trades: { total: int(t.trades), day: int(t.trades_day), week: int(t.trades_week) },
    traders: { total: int(t.traders), day: int(t.traders_day), week: int(t.traders_week) },
    volumeRaw: { total: text(t.volume), day: text(t.volume_day), week: text(t.volume_week) },
    lastIndexedAt: iso((index[0] as Row | undefined)?.at),
    insolventMarkets: int((solvency[0] as Row | undefined)?.insolvent),
  };
}

export type UserRow = { address: string; trades: number; volumeRaw: string; firstSeenAt: string | null; lastSeenAt: string | null };

/** Wallets seen in trades or outcome token transfers, most recent first. `query` is an address prefix. */
export async function listUsers(network: NetworkId, query: string | null, page: number): Promise<UserRow[]> {
  const sql = getSql(network);
  const chain = chainOf(network);
  const prefix = query ? `${query}%` : null;
  const rows = await sql`with trades as (
        select created_at,
          case when event_name = 'Bought' then lower(payload->>'recipient') else lower(payload->>'seller') end as address,
          case when event_name = 'Bought' then (payload->>'usdcIn')::numeric else (payload->>'usdcOut')::numeric end as usdc
        from indexed_events_v2
        where chain_id = ${chain} and canonical and event_name in ('Bought', 'Sold')),
      holders as (
        select lower(to_address) as address from outcome_transfers_v2
        where chain_id = ${chain} and to_address <> '0x0000000000000000000000000000000000000000'),
      everyone as (
        select address, created_at, usdc, 1 as trade from trades
        union all select address, null, 0, 0 from holders)
      select address, sum(trade)::int as trades, coalesce(sum(usdc), 0)::text as volume,
        min(created_at) as first_seen, max(created_at) as last_seen
      from everyone
      where address ~ '^0x[0-9a-f]{40}$' and (${prefix}::text is null or address like ${prefix})
      group by address
      order by max(created_at) desc nulls last, address
      limit ${PAGE_SIZE} offset ${offsetOf(page)}`;
  return (rows as Row[]).map((r) => ({
    address: String(r.address), trades: int(r.trades), volumeRaw: text(r.volume),
    firstSeenAt: iso(r.first_seen), lastSeenAt: iso(r.last_seen),
  }));
}

export type TradeRow = {
  at: string | null;
  kind: 'Bought' | 'Sold';
  side: 'YES' | 'NO' | null;
  trader: string;
  market: string;
  question: string | null;
  usdcRaw: string;
  tokensRaw: string;
  txHash: string;
  block: string;
};

export type TradeFilter = { market?: string | null; trader?: string | null; side?: 'YES' | 'NO' | null; minUsdcRaw?: bigint | null; days?: number | null; page?: number };

/** Router trades, newest first, filtered by market, trader, side, size and age. */
export async function listTrades(network: NetworkId, filter: TradeFilter = {}): Promise<TradeRow[]> {
  const sql = getSql(network);
  const chain = chainOf(network);
  const side = filter.side === 'YES' ? true : filter.side === 'NO' ? false : null;
  const minUsdc = filter.minUsdcRaw === null || filter.minUsdcRaw === undefined ? null : filter.minUsdcRaw.toString();
  const days = filter.days && filter.days > 0 ? Math.min(3650, Math.floor(filter.days)) : null;
  const rows = await sql`with t as (
        select e.created_at, e.event_name, e.transaction_hash, e.block_number, e.log_index,
          lower(e.payload->>'market') as market,
          case when e.event_name = 'Bought' then lower(e.payload->>'recipient') else lower(e.payload->>'seller') end as trader,
          (e.payload->>'yes')::boolean as yes,
          case when e.event_name = 'Bought' then (e.payload->>'usdcIn')::numeric else (e.payload->>'usdcOut')::numeric end as usdc,
          case when e.event_name = 'Bought' then (e.payload->>'tokensOut')::numeric else (e.payload->>'tokensIn')::numeric end as tokens
        from indexed_events_v2 e
        where e.chain_id = ${chain} and e.canonical and e.event_name in ('Bought', 'Sold'))
      select t.*, i.question
      from t
      left join markets_v2 m on m.chain_id = ${chain} and lower(m.market_address) = t.market
      left join markets_index i on i.market_id = m.market_id and i.chain_id = ${chain}
      where (${filter.market ?? null}::text is null or t.market = ${filter.market ?? null})
        and (${filter.trader ?? null}::text is null or t.trader = ${filter.trader ?? null})
        and (${side}::boolean is null or t.yes = ${side})
        and (${minUsdc}::numeric is null or t.usdc >= ${minUsdc}::numeric)
        and (${days}::int is null or t.created_at >= now() - make_interval(days => ${days}::int))
      order by t.block_number desc, t.log_index desc
      limit ${PAGE_SIZE} offset ${offsetOf(filter.page ?? 1)}`;
  return (rows as Row[]).map((r) => ({
    at: iso(r.created_at),
    kind: r.event_name === 'Sold' ? 'Sold' : 'Bought',
    side: r.yes === true ? 'YES' : r.yes === false ? 'NO' : null,
    trader: String(r.trader),
    market: String(r.market),
    question: textOrNull(r.question),
    usdcRaw: text(r.usdc),
    tokensRaw: text(r.tokens),
    txHash: String(r.transaction_hash),
    block: text(r.block_number),
  }));
}

export type MarketRow = {
  marketId: string;
  marketAddress: string;
  version: number;
  /** V2 and V2.1 share protocol version 2; only V2.1 markets have a trading cutoff. */
  isV2_1: boolean;
  question: string | null;
  state: string;
  oracleState: string;
  outcome: string | null;
  closeTime: number;
  voidAfter: number;
  liabilityRaw: string;
  trades: number;
  traders: number;
  volumeRaw: string;
};

export type MarketFilter = { state?: MarketState | null; page?: number };

export function marketStateParam(value: string | string[] | undefined): MarketState | null {
  const v = one(value).toUpperCase();
  return (MARKET_STATES as readonly string[]).includes(v) ? (v as MarketState) : null;
}

/** Indexed V2 and V2.1 markets, newest first, with their trade counts. */
export async function listMarkets(network: NetworkId, filter: MarketFilter = {}): Promise<MarketRow[]> {
  const sql = getSql(network);
  const chain = chainOf(network);
  const rows = await sql`with t as (
        select lower(payload->>'market') as market,
          case when event_name = 'Bought' then lower(payload->>'recipient') else lower(payload->>'seller') end as trader,
          case when event_name = 'Bought' then (payload->>'usdcIn')::numeric else (payload->>'usdcOut')::numeric end as usdc
        from indexed_events_v2
        where chain_id = ${chain} and canonical and event_name in ('Bought', 'Sold')),
      per_market as (
        select market, count(*)::int as trades, count(distinct trader)::int as traders, coalesce(sum(usdc), 0) as volume
        from t group by market)
      select m.market_id, m.market_address, m.protocol_version, m.market_state, m.oracle_state, m.outcome, m.close_time,
        m.void_after, m.collateral_liability::text as liability, i.question,
        (to_jsonb(m.*) ->> 'trading_cutoff') is not null as is_v2_1,
        coalesce(p.trades, 0) as trades, coalesce(p.traders, 0) as traders, coalesce(p.volume, 0)::text as volume
      from markets_v2 m
      left join markets_index i on i.market_id = m.market_id and i.chain_id = ${chain}
      left join per_market p on p.market = lower(m.market_address)
      where m.chain_id = ${chain} and (${filter.state ?? null}::text is null or m.market_state = ${filter.state ?? null})
      order by m.created_block desc, m.market_id
      limit ${PAGE_SIZE} offset ${offsetOf(filter.page ?? 1)}`;
  return (rows as Row[]).map((r) => ({
    marketId: String(r.market_id),
    marketAddress: String(r.market_address),
    version: int(r.protocol_version),
    isV2_1: r.is_v2_1 === true,
    question: textOrNull(r.question),
    state: String(r.market_state),
    oracleState: String(r.oracle_state),
    outcome: textOrNull(r.outcome),
    closeTime: int(r.close_time),
    voidAfter: int(r.void_after),
    liabilityRaw: text(r.liability),
    trades: int(r.trades),
    traders: int(r.traders),
    volumeRaw: text(r.volume),
  }));
}

export type HoldingRow = { marketAddress: string; question: string | null; side: 'YES' | 'NO'; tokensRaw: string; state: string; outcome: string | null };
export type MarketSummary = { market: string; question: string | null; trades: number; spentRaw: string; proceedsRaw: string };
export type UserDetail = { address: string; holdings: HoldingRow[]; markets: MarketSummary[]; trades: TradeRow[] };

/** One wallet: outcome tokens it holds now (from indexed transfers), money in and out per market, and its trades. */
export async function getUserDetail(network: NetworkId, address: string): Promise<UserDetail> {
  const sql = getSql(network);
  const chain = chainOf(network);
  const [holdings, markets, trades] = await Promise.all([
    sql`with moves as (
          select market_id, lower(token_address) as token, amount from outcome_transfers_v2
          where chain_id = ${chain} and lower(to_address) = ${address}
          union all
          select market_id, lower(token_address), -amount from outcome_transfers_v2
          where chain_id = ${chain} and lower(from_address) = ${address}),
        balances as (select market_id, token, sum(amount) as tokens from moves group by market_id, token having sum(amount) > 0)
        select m.market_address, i.question, m.market_state, m.outcome, b.tokens::text as tokens,
          case when b.token = lower(m.yes_token_address) then 'YES' else 'NO' end as side
        from balances b
        join markets_v2 m on m.chain_id = ${chain} and m.market_id = b.market_id
        left join markets_index i on i.market_id = m.market_id and i.chain_id = ${chain}
        order by m.created_block desc
        limit ${PAGE_SIZE}`,
    sql`with t as (
          select lower(payload->>'market') as market, event_name,
            case when event_name = 'Bought' then (payload->>'usdcIn')::numeric else (payload->>'usdcOut')::numeric end as usdc
          from indexed_events_v2
          where chain_id = ${chain} and canonical and event_name in ('Bought', 'Sold')
            and ((event_name = 'Bought' and lower(payload->>'recipient') = ${address})
              or (event_name = 'Sold' and lower(payload->>'seller') = ${address})))
        select t.market, i.question, count(*)::int as trades,
          coalesce(sum(t.usdc) filter (where t.event_name = 'Bought'), 0)::text as spent,
          coalesce(sum(t.usdc) filter (where t.event_name = 'Sold'), 0)::text as proceeds
        from t
        left join markets_v2 m on m.chain_id = ${chain} and lower(m.market_address) = t.market
        left join markets_index i on i.market_id = m.market_id and i.chain_id = ${chain}
        group by t.market, i.question
        order by count(*) desc
        limit ${PAGE_SIZE}`,
    listTrades(network, { trader: address }),
  ]);
  return {
    address,
    holdings: (holdings as Row[]).map((r) => ({
      marketAddress: String(r.market_address), question: textOrNull(r.question), side: r.side === 'YES' ? 'YES' : 'NO',
      tokensRaw: text(r.tokens), state: String(r.market_state), outcome: textOrNull(r.outcome),
    })),
    markets: (markets as Row[]).map((r) => ({
      market: String(r.market), question: textOrNull(r.question), trades: int(r.trades), spentRaw: text(r.spent), proceedsRaw: text(r.proceeds),
    })),
    trades,
  };
}

export type AuditRow = { id: string; at: string | null; actor: string; action: string; payloadHash: string; payload: string; txHash: string | null };

/** The append-only action log of one network (migration 018), newest first. */
export async function listAudit(network: NetworkId, page = 1): Promise<AuditRow[]> {
  const rows = await getSql(network)`select id::text as id, at, actor, action, payload_hash, payload::text as payload, tx_hash
      from admin_audit order by id desc limit ${PAGE_SIZE} offset ${offsetOf(page)}`;
  return (rows as Row[]).map((r) => ({
    id: String(r.id), at: iso(r.at), actor: String(r.actor), action: String(r.action), payloadHash: String(r.payload_hash),
    payload: String(r.payload), txHash: textOrNull(r.tx_hash),
  }));
}
