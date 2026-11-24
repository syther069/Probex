import { NextResponse } from 'next/server';
import { createPublicClient, createWalletClient, decodeEventLog, http, parseAbi, type Address, type Hash } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { arcChain } from '@/lib/contracts';
import { resolveArcRpcUrl } from '@/lib/arc-network';
import {
  ARCSIGNAL_FACTORY_V2_ABI,
  ARCSIGNAL_V2_ENABLED,
  ARCSIGNAL_V2_FACTORY_ADDRESS,
} from '@/lib/contracts-v2';
import { upsertGeneratedMarketIndex } from '@/lib/indexed-markets';
import { fetchVenueMarket } from '@/lib/markets/liveMarketAggregator';
import type { ArcSignalLiveMarket } from '@/lib/markets/liveMarketTypes';
import {
  buildExternalMarketCommitment,
  markExternalSettlementFailure,
  upsertExternalSettlementPromotion,
} from '@/lib/markets/externalSettlement';
import { promotionAnalysis, venueThesisYes } from '@/lib/markets/promotion';
import {
  approvedToPublish, claimForPublish, getCandidate, markFailed, markPublished, planPublication, releaseClaim,
  type PromotionCandidate,
} from '@/lib/markets/promotion-queue';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const RPC_URL = resolveArcRpcUrl();

const V2_METADATA_SCHEMA_VERSION = 1;
const V2_CATEGORY_VERSION = 1;
const V2_ORACLE_POLICY_ID = 1;
const V2_ORACLE_POLICY_VERSION = 1;
const V2_LIVENESS_SECONDS = 3_600n;
const V2_VOID_GRACE_SECONDS = 7_200n;
const V2_PROPOSER_BOND = 1_000_000n;
const V2_ORACLE_REWARD = 0n;

function parseLimit(value: string | null) {
  if (!value) return 6;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 20) return 6;
  return parsed;
}

function parseInitialLiquidity() {
  const raw = process.env.ARCSIGNAL_V2_EXTERNAL_INITIAL_LIQUIDITY_USDC;
  if (!raw) return 25_000_000n;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error('Invalid ARCSIGNAL_V2_EXTERNAL_INITIAL_LIQUIDITY_USDC');
  return BigInt(Math.round(parsed * 1_000_000));
}

const AMM_ABI = parseAbi(['function amm() view returns (address)']);
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** Each candidate's market fetched by id from its venue. A venue error (other than 404) marks it unavailable. */
async function fetchCandidates(candidates: PromotionCandidate[]) {
  const markets: ArcSignalLiveMarket[] = [];
  const unavailable = new Set<string>();
  await Promise.all(candidates.map(async (candidate) => {
    const venueId = candidate.externalMarketId ?? candidate.liveMarketId.split(':').slice(1).join(':');
    try {
      const market = await fetchVenueMarket(candidate.source, venueId);
      if (market) markets.push(market);
    } catch (error) {
      // 404: the venue no longer lists it (planPublication fails it). Anything else: try again next run.
      if (!(error instanceof Error && error.message.startsWith('404'))) unavailable.add(candidate.liveMarketId);
    }
  }));
  return { markets, unavailable };
}

async function promoteLiveMarkets(request: Request) {
  const authorization = authorizeCronRequest(request, { signing: true });
  if (!authorization.ok) return authorization.response;
  if (!ARCSIGNAL_V2_ENABLED || !ARCSIGNAL_V2_FACTORY_ADDRESS) {
    return NextResponse.json({ promoted: false, skipped: true, reason: 'ArcSignal V2 is not deployed/configured' }, { status: 503 });
  }
  if (process.env.ENABLE_LIVE_MARKET_PROMOTION !== 'true') {
    return NextResponse.json({ promoted: false, skipped: true, reason: 'ENABLE_LIVE_MARKET_PROMOTION is not true' });
  }
  const privateKey = process.env.RESOLVER_PRIVATE_KEY;
  if (!privateKey || !/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    return NextResponse.json({ error: 'RESOLVER_PRIVATE_KEY missing or invalid' }, { status: 503 });
  }

  const url = new URL(request.url);
  const limit = parseLimit(url.searchParams.get('limit'));
  const dryRun = url.searchParams.get('dryRun') === 'true';
  const requestedId = url.searchParams.get('id')?.trim();

  // Only operator-approved candidates are published (rebuild plan Phase 3). `?id=` publishes one approved candidate
  // now (by candidate id or live market id); anything not approved, or approved more than 6h ago, is refused.
  let approved: PromotionCandidate[];
  try {
    if (requestedId) {
      const candidate = await getCandidate(requestedId) ?? await getCandidate(`${arcChain.id}:${requestedId}`);
      if (!candidate || candidate.status !== 'approved') {
        return NextResponse.json({ error: 'Only an approved promotion candidate can be published', requestedId }, { status: 409 });
      }
      approved = [candidate];
    } else {
      approved = await approvedToPublish(limit);
    }
  } catch {
    return NextResponse.json({ error: 'Promotion queue unavailable. Has migration 012 been applied?' }, { status: 503 });
  }
  if (approved.length === 0) return NextResponse.json({ promoted: false, attempted: 0, reason: 'No approved candidates' });

  if (dryRun) {
    const venue = await fetchCandidates(approved);
    const plan = planPublication(approved, venue.markets, Date.now(), venue.unavailable);
    return NextResponse.json({
      promoted: false, dryRun: true, requestedId: requestedId ?? null,
      ready: plan.ready.map(({ candidate, closeTimeSec }) => ({ id: candidate.id, question: candidate.question, closeTime: closeTimeSec })),
      failed: plan.failed.map(({ candidate, reason }) => ({ id: candidate.id, reason })),
      skipped: plan.skipped.map(({ candidate, reason }) => ({ id: candidate.id, reason })),
    });
  }

  const account = privateKeyToAccount(privateKey as Hash);
  const transport = http(RPC_URL, { retryCount: 2, retryDelay: 250, timeout: 8_000 });
  const publicClient = createPublicClient({ chain: arcChain, transport });
  const walletClient = createWalletClient({ chain: arcChain, transport, account });
  const creatorRole = await publicClient.readContract({
    address: ARCSIGNAL_V2_FACTORY_ADDRESS,
    abi: ARCSIGNAL_FACTORY_V2_ABI,
    functionName: 'MARKET_CREATOR_ROLE',
  });
  const canCreate = await publicClient.readContract({
    address: ARCSIGNAL_V2_FACTORY_ADDRESS,
    abi: ARCSIGNAL_FACTORY_V2_ABI,
    functionName: 'hasRole',
    args: [creatorRole, account.address],
  });
  if (!canCreate) return NextResponse.json({ error: 'Resolver wallet does not have the V2 market creator role' }, { status: 503 });

  // Claim each candidate (approved → publishing) so an overlapping run cannot publish or fail it too.
  const claimed: PromotionCandidate[] = [];
  for (const candidate of approved) {
    const row = await claimForPublish(candidate.id);
    if (row) claimed.push(row);
  }
  if (claimed.length === 0) {
    return NextResponse.json({ promoted: false, attempted: 0, reason: requestedId ? 'Candidate is being published by another run or its approval is older than 6 hours' : 'Another run is publishing these candidates' }, { status: requestedId ? 409 : 200 });
  }

  // Re-check each market by id at its venue, not in the 90-market list (where it may simply have been outranked).
  const venue = await fetchCandidates(claimed);
  const plan = planPublication(claimed, venue.markets, Date.now(), venue.unavailable);
  for (const { candidate, reason } of plan.failed) await markFailed(candidate.id, reason);
  for (const { candidate } of plan.skipped) await releaseClaim(candidate.id);
  const pending = plan.ready;

  const initialLiquidity = parseInitialLiquidity();
  const results: Array<Record<string, unknown>> = [];
  for (const { candidate, market, closeTimeSec } of pending) {
    const commitment = buildExternalMarketCommitment(market);
    const closeTime = BigInt(closeTimeSec);
    const voidAfter = closeTime + V2_LIVENESS_SECONDS + V2_VOID_GRACE_SECONDS;
    // The odds-gap badge is public only for a match the operator confirmed.
    const confirmedVenues = candidate.matchConfirmed ? candidate.otherVenues : [];
    /** Index, settlement row and queue row for a market that exists on the factory (created now or earlier). */
    const recordOnArc = async (marketAddress: Address, extra: { ammAddress?: Address; createTxHash?: Hash; createdBlock?: bigint } = {}) => {
      const ammAddress = extra.ammAddress ?? await publicClient.readContract({ address: marketAddress, abi: AMM_ABI, functionName: 'amm' })
        .then((value) => (value === ZERO_ADDRESS ? undefined : value as Address)).catch(() => undefined);
      await upsertGeneratedMarketIndex({
        marketId: commitment.marketId,
        category: market.category.toUpperCase(),
        question: market.question,
        analysisJson: JSON.stringify(promotionAnalysis(market, { confirmedVenues })),
        resolutionTime: closeTime,
        createdBlock: extra.createdBlock ?? 0n,
        protocolVersion: 2,
        contractAddress: marketAddress,
        categoryId: commitment.categoryId,
        categoryVersion: V2_CATEGORY_VERSION,
        oraclePolicyId: V2_ORACLE_POLICY_ID,
        oraclePolicyVersion: V2_ORACLE_POLICY_VERSION,
        termsHash: commitment.termsHash,
        resolutionSourceHash: commitment.resolutionSourceHash,
      });
      await upsertExternalSettlementPromotion({
        liveMarket: market,
        arcMarketId: commitment.marketId,
        arcMarketAddress: marketAddress,
        ammAddress,
        createTxHash: extra.createTxHash,
        status: 'PROMOTED',
      });
      await markPublished(candidate.id, commitment.marketId);
      return ammAddress;
    };
    try {
      const existingAddress = await publicClient.readContract({
        address: ARCSIGNAL_V2_FACTORY_ADDRESS,
        abi: ARCSIGNAL_FACTORY_V2_ABI,
        functionName: 'marketById',
        args: [commitment.marketId],
      }) as Address;
      if (existingAddress !== ZERO_ADDRESS) {
        await recordOnArc(existingAddress);
        results.push({ id: market.id, status: 'already-promoted', arcMarketId: commitment.marketId, marketAddress: existingAddress });
        continue;
      }

      const { request: simulated } = await publicClient.simulateContract({
        account,
        address: ARCSIGNAL_V2_FACTORY_ADDRESS,
        abi: ARCSIGNAL_FACTORY_V2_ABI,
        functionName: 'createMarket',
        args: [{
          marketId: commitment.marketId,
          metadataSchemaVersion: V2_METADATA_SCHEMA_VERSION,
          categoryId: commitment.categoryId,
          categoryVersion: V2_CATEGORY_VERSION,
          oraclePolicyId: V2_ORACLE_POLICY_ID,
          oraclePolicyVersion: V2_ORACLE_POLICY_VERSION,
          closeTime,
          liveness: V2_LIVENESS_SECONDS,
          voidAfter,
          proposerBond: V2_PROPOSER_BOND,
          oracleReward: V2_ORACLE_REWARD,
          termsHash: commitment.termsHash,
          resolutionSourceHash: commitment.resolutionSourceHash,
          ancillaryData: commitment.ancillaryData,
          metadataURI: commitment.metadataURI,
          // Stored only by the contract; the venue's leading side, not an AI call (see venueThesisYes).
          thesisPredictsYes: venueThesisYes(market),
          initialLiquidity,
        }],
      });
      const hash = await walletClient.writeContract(simulated);
      const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 1, timeout: 30_000 });
      if (receipt.status !== 'success') throw new Error(`createMarket transaction reverted: ${hash}`);

      let marketAddress: Address | undefined;
      let ammAddress: Address | undefined;
      for (const log of receipt.logs) {
        try {
          const decoded = decodeEventLog({ abi: ARCSIGNAL_FACTORY_V2_ABI, data: log.data, topics: log.topics });
          if (decoded.eventName !== 'MarketCreatedV2') continue;
          const args = decoded.args as { marketId?: Hash; market?: Address; amm?: Address };
          if (String(args.marketId).toLowerCase() !== commitment.marketId.toLowerCase()) continue;
          marketAddress = args.market;
          ammAddress = args.amm;
        } catch {
          // Different contract event in the same transaction.
        }
      }
      if (!marketAddress) throw new Error(`MarketCreatedV2 event missing for ${market.id}`);

      const recordedAmm = await recordOnArc(marketAddress, { ammAddress, createTxHash: hash, createdBlock: receipt.blockNumber ?? 0n });
      results.push({ id: market.id, status: 'promoted', arcMarketId: commitment.marketId, marketAddress, ammAddress: recordedAmm, transactionHash: hash });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The transaction may have mined even though a later step threw (receipt timeout, DB error): ask the factory
      // before recording a failure, so a market that is live on Arc is never marked FAILED.
      const onChain = await publicClient.readContract({
        address: ARCSIGNAL_V2_FACTORY_ADDRESS, abi: ARCSIGNAL_FACTORY_V2_ABI, functionName: 'marketById', args: [commitment.marketId],
      }).catch(() => null) as Address | null;
      if (onChain && onChain !== ZERO_ADDRESS) {
        try {
          await recordOnArc(onChain);
          results.push({ id: market.id, status: 'promoted', arcMarketId: commitment.marketId, marketAddress: onChain, note: message });
        } catch (recordError) {
          // Leave the claim in place: the stuck-publishing release retries it, and marketById makes that safe.
          results.push({ id: market.id, status: 'on-chain-unrecorded', error: recordError instanceof Error ? recordError.message : String(recordError) });
        }
        continue;
      }
      await markExternalSettlementFailure(market, commitment.marketId, message);
      await markFailed(candidate.id, message);
      results.push({ id: market.id, status: 'failed', error: message });
    }
  }

  return NextResponse.json({
    promoted: results.some((result) => result.status === 'promoted' || result.status === 'already-promoted'),
    requestedId: requestedId ?? null,
    approved: approved.length,
    claimed: claimed.length,
    failedChecks: plan.failed.length,
    skipped: plan.skipped.length,
    attempted: pending.length,
    results,
  });
}

export async function GET(request: Request) { return promoteLiveMarkets(request); }
export async function POST(request: Request) { return promoteLiveMarkets(request); }


