import { NextResponse } from 'next/server';
import type { Abi, Address, Hash } from 'viem';
import {
  ARCSIGNAL_MARKET_V2_1_ABI,
  ARCSIGNAL_V2_1_ENABLED,
  OUTCOME_TOKEN_V2_1_ABI,
  PREDICTION_MARKET_AMM_V2_1_ABI,
} from '@/lib/contracts-v2_1';
import { PROBEX_SETTLEMENT_ORACLE_V3_ABI } from '@/lib/contracts-v3-abis';
import { marketScope, type MarketScope } from '@/lib/market-scope';
import { apiNetwork } from '@/lib/network-selection';
import { networkClient, tradesAfter } from '@/lib/router-trades';
import { DUST } from '@/lib/trade-history';
import { v2IndexSyncIds, V2_MARKET_STATES, V2_ORACLE_STATES, V2_OUTCOMES } from '@/lib/v2-indexer-helpers';
import { buildPosition, isPortfolioAddress, type PortfolioMarket, type PortfolioPosition } from '@/lib/v2_1-portfolio';
import { loadWalletPortfolio } from '@/lib/wallet-portfolio';

export const dynamic = 'force-dynamic';

/**
 * Markets looked at in one request. The ones this wallet has ever received tokens in come first, because a claim never
 * expires; the newest others follow, for trades the index has not read yet.
 */
const V3_MARKET_CAP = 300;

type MarketRow = PortfolioMarket & {
  ammAddress: string;
  yesToken: string;
  noToken: string;
  oracleAdapter: string;
  oracleRequestKey: string | null;
};

type Row = Record<string, unknown>;

const noStore = { 'Cache-Control': 'private, no-store' };

function mapMarket(row: Row): MarketRow {
  return {
    marketId: String(row.market_id),
    marketAddress: String(row.market_address),
    ammAddress: String(row.amm_address),
    yesToken: String(row.yes_token_address),
    noToken: String(row.no_token_address),
    oracleAdapter: String(row.oracle_adapter_address),
    oracleRequestKey: row.oracle_request_key ? String(row.oracle_request_key) : null,
    question: row.question ? String(row.question) : null,
    marketState: String(row.market_state),
    oracleState: String(row.oracle_state),
    outcome: row.outcome ? String(row.outcome) : null,
    closeTime: Number(row.close_time),
    tradingCutoff: Number(row.trading_cutoff),
    closedEarlyAt: row.closed_early_at ? Number(row.closed_early_at) : null,
  };
}

/** Trades the browser made and could not have saved yet: `tx=0x…,0x…`, at most 5. */
const hashesOf = (url: string): Hash[] => (new URL(url).searchParams.get('tx') ?? '').split(',')
  .filter((hash): hash is Hash => /^0x[0-9a-fA-F]{64}$/.test(hash)).slice(0, 5);

/**
 * One wallet's positions on one network (`?network=`, default the build network), and on V2.1 its history too
 * (wallet-portfolio.ts). Tokens and results come straight from Arc, so a claim does not depend on the index.
 */
export async function GET(req: Request) {
  const address = new URL(req.url).searchParams.get('address') ?? '';
  if (!isPortfolioAddress(address)) {
    return NextResponse.json({ error: 'Valid wallet address is required' }, { status: 400 });
  }
  const scope = marketScope(apiNetwork(req.url));
  const v3 = scope.version === 'v3';
  // The portfolio of the exchange is not built yet. It never falls back to another network's.
  if (scope.version === 'exchange' || (v3 ? !scope.enabled || !scope.live : !ARCSIGNAL_V2_1_ENABLED)) {
    return NextResponse.json({ enabled: false, source: 'none', complete: true, positions: [], history: [] }, { headers: noStore });
  }
  try {
    const found = v3 ? await loadV3Positions(scope, address) : await loadWalletPortfolio(scope, address, { hashes: hashesOf(req.url) });
    return NextResponse.json({ enabled: true, fetchedAt: new Date().toISOString(), ...found }, { headers: noStore });
  } catch (error) {
    console.error('Portfolio unavailable:', error instanceof Error ? error.message : 'unknown');
    return NextResponse.json(
      { enabled: true, source: 'unavailable', complete: false, positions: [], history: [], error: 'Portfolio is temporarily unavailable' },
      { status: 503, headers: { ...noStore, 'Retry-After': '30' } },
    );
  }
}

/**
 * V3: tokens and results from Arc, and the trades the index has not read yet from the router. When those are too many,
 * cost and profit are unknown rather than wrong.
 */
async function loadV3Positions(scope: MarketScope, address: string) {
  const sql = scope.sql();
  const client = networkClient(scope.network);
  const chainId = BigInt(scope.chainId);
  const wallet = address.toLowerCase();
  const [marketRows, lastBlock] = await Promise.all([
    sql`
      select m.*, i.question
      from markets_v2 m
      left join markets_index i on i.market_id = m.market_id and i.chain_id = ${scope.chainId}
      where m.chain_id = ${chainId} and m.trading_cutoff is not null
      order by exists (
        select 1 from outcome_transfers_v2 t
        where t.chain_id = m.chain_id and t.market_id = m.market_id and lower(t.to_address) = ${wallet}
      ) desc, m.created_block desc
      limit ${V3_MARKET_CAP}
    `,
    sql`select last_block from sync_state where id = ${v2IndexSyncIds(chainId).v3} limit 1`
      .then((rows) => (rows[0] ? Number(rows[0].last_block) : null), () => null),
  ]);
  const markets = (marketRows as Row[]).map(mapMarket);

  const held: { market: MarketRow; yes: bigint; no: bigint }[] = [];
  const balances = await client.multicall({
    allowFailure: true,
    contracts: markets.flatMap((market) => [market.yesToken, market.noToken].map((token) => ({
      address: token as Address, abi: OUTCOME_TOKEN_V2_1_ABI, functionName: 'balanceOf' as const, args: [address as Address] as const,
    }))),
  });
  let failed = 0;
  markets.forEach((market, index) => {
    const [yes, no] = balances.slice(index * 2, index * 2 + 2);
    if (yes.status !== 'success' || no.status !== 'success') { failed += 1; return; }
    const whole = (amount: bigint) => (amount < DUST ? 0n : amount);
    const entry = { market, yes: whole(yes.result as bigint), no: whole(no.result as bigint) };
    if (entry.yes + entry.no > 0n) held.push(entry);
  });
  if (failed === markets.length && markets.length > 0) throw new Error('Chain balance reads failed');

  // Live reserves for the pool price, and the live state of each held market.
  const reserveReads = await client.multicall({
    allowFailure: true,
    contracts: held.map((entry) => ({ address: entry.market.ammAddress as Address, abi: PREDICTION_MARKET_AMM_V2_1_ABI, functionName: 'reserves' as const })),
  });
  const stateReads = await client.multicall({
    allowFailure: true,
    contracts: held.flatMap((entry) => (['marketState', 'oracleState', 'outcome'] as const).map((functionName) => ({
      address: entry.market.marketAddress as Address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName,
    }))),
  });
  held.forEach(({ market }, index) => {
    const [state, oracle, outcome] = stateReads.slice(index * 3, index * 3 + 3);
    if (state.status === 'success') market.marketState = V2_MARKET_STATES[Number(state.result)] ?? market.marketState;
    if (oracle.status === 'success') market.oracleState = V2_ORACLE_STATES[Number(oracle.result)] ?? market.oracleState;
    if (outcome.status === 'success') market.outcome = V2_OUTCOMES[Number(outcome.result)] ?? market.outcome;
  });

  // Dispute deadline: proposedAt + liveness from the settlement oracle, for markets with a proposal open.
  const proposed = held.filter((entry) => entry.market.oracleState === 'PROPOSED' && entry.market.oracleRequestKey);
  const requestReads = await client.multicall({
    allowFailure: true,
    contracts: proposed.map((entry) => ({
      address: entry.market.oracleAdapter as Address, abi: PROBEX_SETTLEMENT_ORACLE_V3_ABI as Abi, functionName: 'getRequest' as const,
      args: [entry.market.oracleRequestKey as Hash] as const,
    })),
  });
  const deadlines = new Map<string, number>();
  proposed.forEach((entry, index) => {
    const read = requestReads[index];
    if (read.status !== 'success') return;
    const request = read.result as { proposedAt: bigint; liveness: bigint };
    deadlines.set(entry.market.marketId, Number(request.proposedAt + request.liveness));
  });

  // Router Bought/Sold for this wallet, for cost and profit. A stored trade can be newer than the index (POST /api/trades),
  // and what the index read after `lastBlock` is in `unread`: only the older rows are taken, so nothing counts twice.
  const eventRows = held.length === 0 ? [] : await sql`
    select event_name, payload, block_number from indexed_events_v2
    where chain_id = ${chainId} and event_name in ('Bought', 'Sold')
      and (lower(payload->>'recipient') = ${wallet} or lower(payload->>'seller') = ${wallet})
  `;
  const unread = held.length === 0 ? [] : lastBlock === null ? null : await tradesAfter(scope.network, lastBlock).catch(() => null);
  const indexed = (eventRows as Row[]).filter((row) => Number(row.block_number) <= (lastBlock ?? 0))
    .map((row) => ({ eventName: String(row.event_name), payload: row.payload }));
  const events = unread && [...indexed, ...unread];

  const nowSec = Math.floor(Date.now() / 1000);
  const positions = held.flatMap(({ market, yes, no }, index): PortfolioPosition[] => {
    const read = reserveReads[index];
    const reserves = read.status === 'success' ? { yes: (read.result as readonly [bigint, bigint])[0], no: (read.result as readonly [bigint, bigint])[1] } : null;
    const position = buildPosition({
      wallet, market, yes, no, reserves, disputeDeadline: deadlines.get(market.marketId) ?? null, events, valueVoided: true, nowSec,
    });
    return position ? [position] : [];
  });
  // Not complete when some balances could not be read, so a position may be missing.
  return { source: 'arc-chain', complete: failed === 0, positions };
}
