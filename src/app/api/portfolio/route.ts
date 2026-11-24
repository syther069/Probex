import { NextResponse } from 'next/server';
import { sideTokens, type AnalysisLike } from '@/lib/market-display';
import { getSql } from '@/lib/db';
import { publicClient, ARCSIGNAL_ADDRESS, ARCSIGNAL_ABI, CANCELLATION_REFUNDS_ENABLED, arcChain } from '@/lib/contracts';
import { decodeEventLog, formatUnits, type Address } from 'viem';
import { calculateParimutuelPnL, deriveMarketStatus, mapCategory } from '@/lib/parimutuel-math';
import { getChainMarketSnapshot } from '@/lib/market-source';
import { getMarketIndexHealth, isMarketIndexUsable } from '@/lib/indexed-markets';

export const dynamic = 'force-dynamic';

function isAddress(value: string) {
  return /^0x[a-fA-F0-9]{40}$/.test(value);
}

type ChainMarket = {
  marketId: string;
  category: string;
  question: string;
  resolutionTime: bigint;
  followPool: bigint;
  fadePool: bigint;
  resolved: boolean;
  outcome: number;
  /** The token the follow side buys and the real AI pick, for YES/NO position labels. */
  followToken: 'YES' | 'NO';
  aiPick: 'YES' | 'NO' | null;
};

function positionFromChain(
  market: ChainMarket,
  side: 0 | 1,
  stakeRaw: bigint,
  claimed: boolean,
  refundStakeRaw = 0n,
  refundRepresentative = false,
) {
  const outcome = Number(market.outcome);
  const pnl = calculateParimutuelPnL({
    side,
    stakeRaw,
    resolved: market.resolved,
    outcome,
    followPool: market.followPool,
    fadePool: market.fadePool,
  });

  const status = deriveMarketStatus({
    resolved: market.resolved,
    outcome,
    resolutionTime: Number(market.resolutionTime),
  });
  const refundable = CANCELLATION_REFUNDS_ENABLED
    && market.resolved
    && outcome === 0
    && refundRepresentative
    && !claimed;

  return {
    marketId: market.marketId,
    side,
    stakeRaw: String(stakeRaw),
    stakeUsdc: pnl.stakeUsdc,
    claimed,
    isResolved: market.resolved,
    outcome,
    status,
    userWon: pnl.userWon,
    payout: refundable ? Number(formatUnits(refundStakeRaw, 6)) : pnl.payout,
    netPnl: pnl.netPnl,
    refundable,
    market: {
      marketId: market.marketId,
      category: mapCategory(market.category),
      question: market.question,
      resolutionTime: Number(market.resolutionTime),
      followPool: String(market.followPool),
      fadePool: String(market.fadePool),
      resolved: market.resolved,
      outcome,
      status,
      followToken: market.followToken,
      aiPick: market.aiPick,
    },
  };
}

async function readPositionFromTransaction(txHash: string, address: string) {
  const receipt = await publicClient.getTransactionReceipt({ hash: txHash as `0x${string}` });
  if (receipt.status !== 'success' || receipt.to?.toLowerCase() !== ARCSIGNAL_ADDRESS.toLowerCase()) {
    throw new Error('The stake transaction was not finalized successfully on the ArcSignal contract.');
  }

  const stakedLog = receipt.logs.find((log) => {
    if (log.address.toLowerCase() !== ARCSIGNAL_ADDRESS.toLowerCase()) return false;
    try {
      const decoded = decodeEventLog({ abi: ARCSIGNAL_ABI, data: log.data, topics: log.topics });
      if (decoded.eventName !== 'Staked') return false;
      const args = decoded.args as { marketId?: string; user?: string };
      return args.user?.toLowerCase() === address.toLowerCase();
    } catch {
      return false;
    }
  });

  if (!stakedLog) throw new Error('No matching stake event was found in the transaction.');

  const decoded = decodeEventLog({ abi: ARCSIGNAL_ABI, data: stakedLog.data, topics: stakedLog.topics });
  const args = decoded.args as { marketId: string; user: Address; side: number; amount: bigint };
  const rawMarket = await publicClient.readContract({
    address: ARCSIGNAL_ADDRESS,
    abi: ARCSIGNAL_ABI,
    functionName: 'getMarket',
    args: [args.marketId],
  }) as Omit<ChainMarket, 'followToken' | 'aiPick'> & { analysisJson?: string };
  let storedAnalysis: AnalysisLike = null;
  try {
    storedAnalysis = rawMarket.analysisJson ? JSON.parse(rawMarket.analysisJson) as AnalysisLike : null;
  } catch {
    storedAnalysis = null;
  }
  const market: ChainMarket = { ...rawMarket, ...sideTokens(storedAnalysis) };
  const side = Number(args.side) as 0 | 1;
  const claimed = market.resolved
    ? await publicClient.readContract({
        address: ARCSIGNAL_ADDRESS,
        abi: ARCSIGNAL_ABI,
        functionName: 'claimed',
        args: [args.marketId, address as Address],
      }) as boolean
    : false;

  return positionFromChain(market, side, args.amount, claimed);
}

async function readPositionsFromChainSnapshot(address: string) {
  const snapshot = await getChainMarketSnapshot();
  const contracts = snapshot.markets.flatMap((market) => [
    {
      address: ARCSIGNAL_ADDRESS,
      abi: ARCSIGNAL_ABI,
      functionName: 'followStakes' as const,
      args: [market.marketId, address as Address] as const,
    },
    {
      address: ARCSIGNAL_ADDRESS,
      abi: ARCSIGNAL_ABI,
      functionName: 'fadeStakes' as const,
      args: [market.marketId, address as Address] as const,
    },
    {
      address: ARCSIGNAL_ADDRESS,
      abi: ARCSIGNAL_ABI,
      functionName: 'claimed' as const,
      args: [market.marketId, address as Address] as const,
    },
  ]);
  const reads = await publicClient.multicall({
    contracts,
    allowFailure: true,
  });

  const positions: ReturnType<typeof positionFromChain>[] = [];
  let failedMarkets = 0;
  for (let index = 0; index < snapshot.markets.length; index += 1) {
    const followResult = reads[index * 3];
    const fadeResult = reads[index * 3 + 1];
    const claimedResult = reads[index * 3 + 2];
    if (
      followResult.status !== 'success'
      || fadeResult.status !== 'success'
      || claimedResult.status !== 'success'
    ) {
      failedMarkets += 1;
      continue;
    }

    const market = snapshot.markets[index];
    const followStake = followResult.result as bigint;
    const fadeStake = fadeResult.result as bigint;
    const claimed = claimedResult.result as boolean;
    const chainMarket: ChainMarket = {
      marketId: market.marketId,
      category: market.category,
      question: market.question ?? market.marketId,
      resolutionTime: BigInt(market.resolutionTime),
      followPool: market.followPool,
      fadePool: market.fadePool,
      resolved: market.resolved,
      outcome: market.outcome === 'FOLLOW' ? 1 : market.outcome === 'FADE' ? 2 : 0,
      ...sideTokens(market.analysis as AnalysisLike),
    };

    const refundStake = followStake + fadeStake;
    if (followStake > 0n) {
      positions.push(positionFromChain(chainMarket, 0, followStake, claimed, refundStake, true));
    }
    if (fadeStake > 0n) {
      positions.push(positionFromChain(chainMarket, 1, fadeStake, claimed, refundStake, followStake === 0n));
    }
  }

  return {
    positions,
    complete: snapshot.complete && failedMarkets === 0,
    failedMarkets,
    coveredMarkets: snapshot.markets.length,
    fetchedAt: snapshot.fetchedAt,
  };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const address = url.searchParams.get('address') ?? '';
  if (!isAddress(address)) return NextResponse.json({ error: 'Valid wallet address is required' }, { status: 400 });

  // A freshly finalized trade can arrive before Neon/background indexing. Read
  // the receipt directly when the client supplies the transaction hash so the
  // portfolio does not briefly show a false empty state.
  const txHash = url.searchParams.get('txHash')?.trim();
  if (txHash) {
    if (!/^0x[a-fA-F0-9]{64}$/.test(txHash)) {
      return NextResponse.json({ error: 'Valid transaction hash is required' }, { status: 400 });
    }
    try {
      const position = await readPositionFromTransaction(txHash, address);
      return NextResponse.json(
        { source: 'onchain', complete: true, positions: [position], txHash },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    } catch (error) {
      return NextResponse.json({
        source: 'onchain',
        complete: false,
        error: error instanceof Error ? error.message : 'Trade is not available yet',
      }, {
        status: 409,
        headers: { 'Cache-Control': 'private, no-store' },
      });
    }
  }

  try {
    const sql = getSql();
    const [rows, indexHealth, latestBlock] = await Promise.all([sql`
      select
        p.market_id,
        p.side,
        p.amount,
        m.category,
        m.question,
        m.resolution_time,
        m.follow_pool,
        m.fade_pool,
        m.resolved,
        m.outcome,
        m.status,
        m.analysis_json,
        sum(p.amount) over (
          partition by p.market_id, lower(p.wallet_address)
        ) as market_user_stake,
        row_number() over (
          partition by p.market_id, lower(p.wallet_address)
          order by p.side asc
        ) as position_rank,
        case when c.market_id is null then false else true end as claimed
      from positions_index p
      join markets_index m on m.market_id = p.market_id
      left join claims_index c
        on c.market_id = p.market_id and lower(c.wallet_address) = lower(${address})
      where lower(p.wallet_address) = lower(${address}) and p.amount > 0 and m.chain_id = ${arcChain.id}
      order by p.last_staked_block desc nulls last
    `, getMarketIndexHealth(), publicClient.getBlockNumber()]);
    if (!indexHealth || !isMarketIndexUsable(indexHealth, latestBlock)) {
      throw new Error('Portfolio index is stale');
    }

    return NextResponse.json({
      source: 'neon',
      complete: true,
      fetchedAt: new Date(indexHealth.updatedAtMs).toISOString(),
      indexedBlock: indexHealth.lastBlock.toString(),
      positions: rows.map((row) => {
        const side = Number(row.side) as 0 | 1;
        const stakeRaw = BigInt(String(row.amount));
        const resolved = Boolean(row.resolved);
        const outcome = Number(row.outcome);
        const followPool = BigInt(String(row.follow_pool ?? 0));
        const fadePool = BigInt(String(row.fade_pool ?? 0));
        const claimed = Boolean(row.claimed);
        const refundable = CANCELLATION_REFUNDS_ENABLED
          && resolved
          && outcome === 0
          && Number(row.position_rank) === 1
          && !claimed;

        const pnl = calculateParimutuelPnL({
          side,
          stakeRaw,
          resolved,
          outcome,
          followPool,
          fadePool,
        });

        const status = deriveMarketStatus({
          resolved,
          outcome,
          statusString: String(row.status ?? ''),
          resolutionTime: Number(row.resolution_time),
        });

        return {
          marketId: String(row.market_id),
          side,
          stakeRaw: String(stakeRaw),
          stakeUsdc: pnl.stakeUsdc,
          claimed,
          isResolved: resolved,
          outcome,
          status,
          userWon: pnl.userWon,
          payout: refundable
            ? Number(formatUnits(BigInt(String(row.market_user_stake ?? 0)), 6))
            : pnl.payout,
          netPnl: pnl.netPnl,
          refundable,
          market: {
            marketId: row.market_id,
            category: mapCategory(String(row.category)),
            question: String(row.question),
            resolutionTime: Number(row.resolution_time),
            followPool: String(followPool),
            fadePool: String(fadePool),
            resolved,
            outcome,
            status,
            ...sideTokens(row.analysis_json as AnalysisLike),
          },
        };
      }),
    }, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    console.error('Portfolio index unavailable:', error);
    try {
      const fallback = await readPositionsFromChainSnapshot(address);
      return NextResponse.json({
        source: 'arc-chain',
        complete: fallback.complete,
        positions: fallback.positions,
        coveredMarkets: fallback.coveredMarkets,
        failedMarkets: fallback.failedMarkets,
        fetchedAt: fallback.fetchedAt,
        warning: fallback.complete
          ? undefined
          : 'Portfolio recovery covers the latest bounded ARC market snapshot.',
      }, {
        headers: { 'Cache-Control': 'private, no-store' },
      });
    } catch (chainError) {
      console.error('Portfolio ARC fallback unavailable:', chainError);
      return NextResponse.json({
        source: 'unavailable',
        complete: false,
        positions: [],
        error: 'Portfolio is temporarily unavailable',
      }, {
        status: 503,
        headers: {
          'Cache-Control': 'private, no-store',
          'Retry-After': '30',
        },
      });
    }
  }
}
