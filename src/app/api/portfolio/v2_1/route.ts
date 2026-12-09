import { NextResponse } from 'next/server';
import type { Address, Hash } from 'viem';
import { getSql } from '@/lib/db';
import { arcChain, publicClient } from '@/lib/contracts';
import {
  ARCSIGNAL_MARKET_V2_1_ABI,
  ARCSIGNAL_V2_1_ENABLED,
  OUTCOME_TOKEN_V2_1_ABI,
  PREDICTION_MARKET_AMM_V2_1_ABI,
  SETTLEMENT_ORACLE_V2_1_ABI,
} from '@/lib/contracts-v2_1';
import { isMarketIndexUsable } from '@/lib/indexed-markets';
import { v2IndexSyncIds, V2_MARKET_STATES, V2_ORACLE_STATES, V2_OUTCOMES } from '@/lib/v2-indexer-helpers';
import {
  buildPosition,
  isPortfolioAddress,
  netHoldings,
  type PortfolioMarket,
  type PortfolioPosition,
} from '@/lib/v2_1-portfolio';

export const dynamic = 'force-dynamic';

/** Markets read on chain in the stale-index fallback. V2.1 has few markets; the cap keeps one multicall bounded. */
const FALLBACK_MARKET_CAP = 300;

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

async function indexIsUsable(sql: ReturnType<typeof getSql>): Promise<boolean> {
  const [rows, latest] = await Promise.all([
    sql`select last_block, updated_at from sync_state where id = ${v2IndexSyncIds(BigInt(arcChain.id)).v2_1} limit 1`,
    publicClient.getBlockNumber(),
  ]);
  if (!rows[0]) return false;
  const updatedAtMs = Date.parse(String(rows[0].updated_at));
  if (!Number.isFinite(updatedAtMs)) return false;
  return isMarketIndexUsable({ lastBlock: BigInt(String(rows[0].last_block)), updatedAtMs }, latest);
}

export async function GET(req: Request) {
  const address = new URL(req.url).searchParams.get('address') ?? '';
  if (!isPortfolioAddress(address)) {
    return NextResponse.json({ error: 'Valid wallet address is required' }, { status: 400 });
  }
  if (!ARCSIGNAL_V2_1_ENABLED) {
    return NextResponse.json({ enabled: false, source: 'none', complete: true, positions: [] }, { headers: noStore });
  }

  try {
    const sql = getSql();
    const chainId = BigInt(arcChain.id);
    const wallet = address.toLowerCase();
    const [marketRows, usable] = await Promise.all([
      sql`
        select m.*, i.question
        from markets_v2 m
        left join markets_index i on i.market_id = m.market_id and i.chain_id = ${arcChain.id}
        where m.chain_id = ${chainId} and m.trading_cutoff is not null
        order by m.created_block desc
        limit ${FALLBACK_MARKET_CAP}
      `,
      indexIsUsable(sql).catch(() => false),
    ]);
    const markets = (marketRows as Row[]).map(mapMarket);
    const byToken = new Map<string, { market: MarketRow; side: 'yes' | 'no' }>();
    for (const market of markets) {
      byToken.set(market.yesToken.toLowerCase(), { market, side: 'yes' });
      byToken.set(market.noToken.toLowerCase(), { market, side: 'no' });
    }

    const held = new Map<string, { market: MarketRow; yes: bigint; no: bigint }>();
    const hold = (market: MarketRow, side: 'yes' | 'no', amount: bigint) => {
      if (amount <= 0n) return;
      const entry = held.get(market.marketId) ?? { market, yes: 0n, no: 0n };
      entry[side] = amount;
      held.set(market.marketId, entry);
    };

    if (usable) {
      const transfers = await sql`
        select token_address, from_address, to_address, amount
        from outcome_transfers_v2
        where chain_id = ${chainId} and (lower(from_address) = ${wallet} or lower(to_address) = ${wallet})
      `;
      const balances = netHoldings(wallet, (transfers as Row[]).map((row) => ({
        token: String(row.token_address),
        from: String(row.from_address),
        to: String(row.to_address),
        amount: String(row.amount),
      })));
      for (const [token, amount] of balances) {
        const hit = byToken.get(token);
        if (hit) hold(hit.market, hit.side, amount);
      }
    } else {
      // Index is stale: the chain is the source of truth for balances, as /api/portfolio does for V1.
      const reads = await publicClient.multicall({
        allowFailure: true,
        contracts: markets.flatMap((market) => [
          { address: market.yesToken as Address, abi: OUTCOME_TOKEN_V2_1_ABI, functionName: 'balanceOf' as const, args: [address as Address] as const },
          { address: market.noToken as Address, abi: OUTCOME_TOKEN_V2_1_ABI, functionName: 'balanceOf' as const, args: [address as Address] as const },
        ]),
      });
      let failed = 0;
      markets.forEach((market, index) => {
        const yes = reads[index * 2];
        const no = reads[index * 2 + 1];
        if (yes.status !== 'success' || no.status !== 'success') { failed += 1; return; }
        hold(market, 'yes', yes.result as bigint);
        hold(market, 'no', no.result as bigint);
      });
      if (failed === markets.length && markets.length > 0) throw new Error('Chain balance reads failed');
    }

    const heldMarkets = [...held.values()];
    const marketIds = heldMarkets.map((entry) => entry.market.marketId);

    // Live reserves for the AMM price, and (stale index only) the live state of each held market.
    const reserveReads = await publicClient.multicall({
      allowFailure: true,
      contracts: heldMarkets.map((entry) => ({
        address: entry.market.ammAddress as Address, abi: PREDICTION_MARKET_AMM_V2_1_ABI, functionName: 'reserves' as const,
      })),
    });
    if (!usable) {
      const stateReads = await publicClient.multicall({
        allowFailure: true,
        contracts: heldMarkets.flatMap((entry) => (['marketState', 'oracleState', 'outcome'] as const).map((functionName) => ({
          address: entry.market.marketAddress as Address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName,
        }))),
      });
      heldMarkets.forEach((entry, index) => {
        const [state, oracle, outcome] = stateReads.slice(index * 3, index * 3 + 3);
        if (state.status === 'success') entry.market.marketState = V2_MARKET_STATES[Number(state.result)] ?? entry.market.marketState;
        if (oracle.status === 'success') entry.market.oracleState = V2_ORACLE_STATES[Number(oracle.result)] ?? entry.market.oracleState;
        if (outcome.status === 'success') entry.market.outcome = V2_OUTCOMES[Number(outcome.result)] ?? entry.market.outcome;
      });
    }

    // Dispute deadline: proposedAt + liveness from the settlement oracle, for markets with a proposal open.
    const proposed = heldMarkets.filter((entry) => entry.market.oracleState === 'PROPOSED' && entry.market.oracleRequestKey);
    const requestReads = await publicClient.multicall({
      allowFailure: true,
      contracts: proposed.map((entry) => ({
        address: entry.market.oracleAdapter as Address, abi: SETTLEMENT_ORACLE_V2_1_ABI, functionName: 'getRequest' as const,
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

    // Router Bought/Sold for this wallet, for cost and profit. Empty until the indexer has read the router.
    const eventRows = marketIds.length === 0 ? [] : await sql`
      select event_name, payload from indexed_events_v2
      where chain_id = ${chainId} and event_name in ('Bought', 'Sold')
        and (lower(payload->>'recipient') = ${wallet} or lower(payload->>'seller') = ${wallet})
    `;
    const events = (eventRows as Row[]).map((row) => ({ eventName: String(row.event_name), payload: row.payload }));

    const nowSec = Math.floor(Date.now() / 1000);
    const positions: PortfolioPosition[] = [];
    heldMarkets.forEach((entry, index) => {
      const reserve = reserveReads[index];
      const reserves = reserve.status === 'success'
        ? { yes: (reserve.result as readonly [bigint, bigint])[0], no: (reserve.result as readonly [bigint, bigint])[1] }
        : null;
      const position = buildPosition({
        wallet,
        market: entry.market,
        yes: entry.yes,
        no: entry.no,
        reserves,
        disputeDeadline: deadlines.get(entry.market.marketId) ?? null,
        events,
        nowSec,
      });
      if (position) positions.push(position);
    });

    return NextResponse.json({
      enabled: true,
      source: usable ? 'neon' : 'arc-chain',
      complete: true,
      fetchedAt: new Date().toISOString(),
      positions,
    }, { headers: noStore });
  } catch (error) {
    console.error('V2.1 portfolio unavailable:', error);
    return NextResponse.json(
      { enabled: true, source: 'unavailable', complete: false, positions: [], error: 'Portfolio is temporarily unavailable' },
      { status: 503, headers: { ...noStore, 'Retry-After': '30' } },
    );
  }
}
