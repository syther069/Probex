import { NextResponse } from 'next/server';
import { createPublicClient, createWalletClient, decodeEventLog, erc20Abi, http, type Address, type Hash } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { arcChain } from '@/lib/contracts';
import { activeArcNetworkId, resolveArcRpcUrl } from '@/lib/arc-network';
import { ARCSIGNAL_FACTORY_V2_1_ABI, ARCSIGNAL_MARKET_V2_1_ABI, V2_1_ORACLE_POLICY } from '@/lib/contracts-v2_1';
import { ARC_USDC_ADDRESS } from '@/lib/v2_1-trade';
import { creationTarget } from '@/lib/v2-creation-target';
import { checkV2SettlementReady, v2OraclePolicyVersion } from '@/lib/v2-settlement-readiness';
import { upsertGeneratedMarketIndex } from '@/lib/indexed-markets';
import { clearChainMarketSnapshotCache } from '@/lib/market-source';
import { clearMarketCache } from '@/lib/markets';
import { approvedIntentsToPublish, ladderMembers, livePriceIntents, markIntentsFailed, markIntentsFailedEach, markIntentsPublished } from '@/lib/x-intents-store';
import {
  buildIntentMarket, checkLiquidityBounds, creationParams, intentFundingPlan, intentInitialLiquidity, planPublish, publishNetworkGuard, publishUnit, PublishPendingError, shouldStartUnit,
  X_INTENTS_PUBLISH_PAGE,
  RECEIPT_TIMEOUT_MS, X_INTENTS_PUBLISH_PER_RUN, type CreatedBatch, type IntentMarket, type OnChainTerms, type UnitResult,
} from '@/lib/x-intents-publish';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// 120 s so a unit that needs approve then createMarkets (two 25 s receipt waits, 60 s with overhead) can start.
export const maxDuration = 120;

/**
 * X Intents publish (plan T7): approved intents become V2.1 markets on Arc testnet, up to 3 per run. A ladder is
 * created in one createMarkets transaction, so all its steps go live together or none do. Order of checks: cron
 * auth, ENABLE_X_INTENTS, the testnet-only network guard (mainnet refused in code, spec §9), V2.1 as the creation
 * target, the creator role, then settlement readiness for the oracle policy each unit needs.
 */
async function run(request: Request) {
  const startedAt = Date.now();
  const authorization = authorizeCronRequest(request, { signing: true });
  if (!authorization.ok) return authorization.response;
  if (process.env.ENABLE_X_INTENTS !== 'true') {
    return NextResponse.json({ skipped: true, reason: 'ENABLE_X_INTENTS is not true' });
  }

  const transport = http(resolveArcRpcUrl(), { retryCount: 2, retryDelay: 250, timeout: 8_000 });
  const publicClient = createPublicClient({ chain: arcChain, transport });
  const rpcChainId = await publicClient.getChainId().catch(() => null);
  const guard = publishNetworkGuard({
    networkId: activeArcNetworkId, chainId: arcChain.id, rpcChainId, allowNetworks: process.env.X_INTENTS_ALLOW_PUBLISH_NETWORKS,
  });
  if (!guard.ok) return NextResponse.json({ skipped: true, reason: guard.reason });

  const target = creationTarget();
  if (target?.generation !== 'v2.1') {
    return NextResponse.json({ skipped: true, reason: 'V2.1 is not the creation target (NEXT_PUBLIC_ENABLE_V2_1 and its addresses)' });
  }

  // Fail closed: a bad liquidity setting refuses publishing, it never falls back to 0.
  const liquidity = intentInitialLiquidity();
  if (!liquidity.ok) return NextResponse.json({ error: liquidity.error }, { status: 503 });
  const initialLiquidity = liquidity.amount;

  const privateKey = process.env.RESOLVER_PRIVATE_KEY;
  if (!privateKey || !/^0x[a-fA-F0-9]{64}$/.test(privateKey)) {
    return NextResponse.json({ error: 'Market creator key is not configured' }, { status: 503 });
  }

  try {
    const account = privateKeyToAccount(privateKey as Hash);
    const creatorRole = await publicClient.readContract({ address: target.address, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'MARKET_CREATOR_ROLE' });
    const canCreate = await publicClient.readContract({
      address: target.address, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'hasRole', args: [creatorRole, account.address],
    });
    if (!canCreate) return NextResponse.json({ error: 'The creator wallet does not have the V2.1 market creator role' }, { status: 503 });
    // The factory's own limits are the authority; the static constants are only sanity bounds. A refusal leaves every
    // approved intent untouched for the next run.
    if (initialLiquidity > 0n) {
      const [min, max] = await Promise.all([
        publicClient.readContract({ address: target.address, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'MIN_INITIAL_LIQUIDITY' }),
        publicClient.readContract({ address: target.address, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'maxInitialLiquidity' }),
      ]);
      const bounds = checkLiquidityBounds(initialLiquidity, { min: min as bigint, max: max as bigint });
      if (!bounds.ok) return NextResponse.json({ error: bounds.error, refused: 'initial liquidity', units: 0 }, { status: 503 });
    }
    const walletClient = createWalletClient({ chain: arcChain, transport, account });

    const approved = await approvedIntentsToPublish(arcChain.id, X_INTENTS_PUBLISH_PAGE);
    // Never a second price market with the same coin, threshold and time: the market id comes from the intent id, so the
    // chain would accept the copy. Judged per publish unit on the whole page (audit 1.1): a ladder with a duplicate step
    // is failed whole, never published in part, and a ladder cut by the page boundary waits.
    const published = approved.some((r) => r.kind === 'price') ? (await livePriceIntents(arcChain.id)).filter((p) => p.status === 'published') : [];
    // Pre-live audit 1.2: every stored row of each ladder on the page, so a ladder is published only when it is whole.
    const ladderIds = [...new Set(approved.map((r) => r.ladderId).filter((id): id is string => !!id))];
    const members = await ladderMembers(arcChain.id, ladderIds);
    const { units, duplicates } = planPublish(approved, published, { perRun: X_INTENTS_PUBLISH_PER_RUN, page: X_INTENTS_PUBLISH_PAGE, members });

    // Readiness once per oracle policy: price intents use policy 1, event and word_watch policy 2 (spec §7).
    const policies = {
      crypto: { id: V2_1_ORACLE_POLICY.crypto.id, version: v2OraclePolicyVersion() },
      event: { id: V2_1_ORACLE_POLICY.event.id, version: V2_1_ORACLE_POLICY.event.version },
    } as const;
    const readiness = new Map<'crypto' | 'event', Awaited<ReturnType<typeof checkV2SettlementReady>>>();
    const ready = async (kind: 'crypto' | 'event') => {
      if (!readiness.has(kind)) {
        readiness.set(kind, await checkV2SettlementReady({
          client: publicClient, factory: target.address, policyId: policies[kind].id, policyVersion: policies[kind].version,
          requireOracleFactory: true,
        }));
      }
      return readiness.get(kind)!;
    };

    const createMarkets = async (markets: IntentMarket[]): Promise<CreatedBatch> => {
      const { request: simulated } = await publicClient.simulateContract({
        account, address: target.address, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'createMarkets', args: [markets.map(creationParams)],
      });
      const hash = await walletClient.writeContract(simulated);
      // After sending, a failed wait is "unknown", not failed: the next run's marketById check settles it.
      const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 1, timeout: RECEIPT_TIMEOUT_MS })
        .catch((error) => { throw new PublishPendingError(hash, error instanceof Error ? error.message : String(error)); });
      if (receipt.status !== 'success') throw new Error(`createMarkets transaction reverted: ${hash}`);
      const addresses = new Map<string, Address>();
      for (const log of receipt.logs) {
        try {
          const decoded = decodeEventLog({ abi: ARCSIGNAL_FACTORY_V2_1_ABI, data: log.data, topics: log.topics });
          if (decoded.eventName !== 'MarketCreatedV2_1') continue;
          const args = decoded.args as { marketId: Hash; market: Address };
          addresses.set(String(args.marketId).toLowerCase(), args.market);
        } catch { /* not a factory event */ }
      }
      return { hash, blockNumber: receipt.blockNumber, addresses };
    };

    const results: (UnitResult | { status: 'skipped' | 'duplicate'; intentIds: string[]; reason: string })[] = [];
    // One write for every duplicate step, so a ladder with a duplicate step is failed whole, never in part.
    await markIntentsFailedEach(arcChain.id, duplicates.map((d) => ({ intentId: d.intentId, error: d.reason })));
    for (const { intentId, reason } of duplicates) results.push({ status: 'duplicate', intentIds: [intentId], reason });
    for (const unit of units) {
      // Review A: stop starting units while maxDuration cannot cover one (re-checked below when approve is needed).
      if (!shouldStartUnit(startedAt, Date.now(), maxDuration)) {
        results.push({ status: 'skipped', intentIds: unit.intents.map((i) => i.id), reason: 'time budget: next run' });
        continue;
      }
      // Audit 1.5: publishUnit asks the factory first; this runs only when a new transaction is needed, so a market that
      // already exists is reconciled whatever the readiness, balance or allowance. A reason leaves the rows approved.
      const beforeSend = async (): Promise<string | null> => {
        const kinds = new Set(unit.intents.map((i) => (i.kind === 'price' ? 'crypto' as const : 'event' as const)));
        for (const kind of kinds) {
          const r = await ready(kind);
          // Not ready is not the intent's fault: it stays approved and is tried again next run.
          if (!r.ready) return r.reason;
        }
        // The factory pulls oracleReward + initialLiquidity per market from the operator with transferFrom.
        if (initialLiquidity <= 0n) return null;
        const [balance, allowance] = await Promise.all([
          publicClient.readContract({ address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] }),
          publicClient.readContract({ address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'allowance', args: [account.address, target.address] }),
        ]);
        const funding = intentFundingPlan({ amount: initialLiquidity, marketCount: unit.intents.length, balance, allowance });
        // Short on USDC is not the intent's fault: it stays approved and is tried again next run.
        if (!funding.ok) return funding.reason;
        if (!funding.needsApprove) return null;
        // approve + createMarkets wait for two receipts; never start the pair unless both fit, so a unit is not cut off
        // between them. The unit stays approved and the next run retries it (publishUnit's marketById check).
        if (!shouldStartUnit(startedAt, Date.now(), maxDuration, true)) return 'time budget: next run';
        // An approve that fails or is not confirmed skips this unit only (it stays approved for the next run); it must
        // not abort the run and lose what earlier units already published.
        const approveError = await (async () => {
          const approveHash = await walletClient.writeContract({
            address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'approve', args: [target.address, funding.total],
          });
          const approval = await publicClient.waitForTransactionReceipt({ hash: approveHash, confirmations: 1, timeout: RECEIPT_TIMEOUT_MS });
          return approval.status === 'success' ? null : `USDC approve reverted: ${approveHash}`;
        })().catch((error) => (error instanceof Error ? error.message : String(error)));
        return approveError ? `approve not confirmed: ${approveError}`.replace(/\s+/g, ' ').slice(0, 200) : null;
      };

      const outcome = await publishUnit(unit, {
        // `at` is a fresh clock read right before sending; null reconciles a market already on chain (audit 1.3).
        build: (intent, at) => buildIntentMarket(intent, at ?? new Date(), { target, initialLiquidity, reconcile: at === null }),
        now: () => new Date(),
        createMarkets,
        indexMarket: (market, created) => upsertGeneratedMarketIndex({
          marketId: market.marketId, category: market.category, question: market.question, analysisJson: market.analysisJson,
          resolutionTime: market.closeTime, createdBlock: created.blockNumber, protocolVersion: 2,
          contractAddress: created.contractAddress, categoryId: market.categoryId, categoryVersion: market.categoryVersion,
          oraclePolicyId: market.oraclePolicyId, oraclePolicyVersion: market.oraclePolicyVersion, termsHash: market.termsHash,
          resolutionSourceHash: market.resolutionSourceHash,
        }),
        markPublished: (entries) => markIntentsPublished(arcChain.id, entries),
        markFailed: (intentIds, error) => markIntentsFailed(arcChain.id, intentIds, error),
        beforeSend,
        lookupMarkets: async (marketIds) => new Map(await Promise.all(marketIds.map(async (id) => [
          id.toLowerCase(),
          await publicClient.readContract({ address: target.address, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'marketById', args: [id] }) as Address,
        ] as const))),
        // Read-only (independent audit, phase 8): a market found by its id is checked against the intent before it is recorded.
        factory: target.address,
        readMarketTerms: async (address): Promise<OnChainTerms> => {
          const read = (functionName: 'marketId' | 'factory' | 'closeTime' | 'termsHash' | 'resolutionSourceHash' | 'ancillaryDataHash' | 'categoryId' | 'oraclePolicyId') =>
            publicClient.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName });
          const [marketId, factory, closeTime, termsHash, resolutionSourceHash, ancillaryDataHash, categoryId, oraclePolicyId] = await Promise.all([
            read('marketId'), read('factory'), read('closeTime'), read('termsHash'), read('resolutionSourceHash'), read('ancillaryDataHash'),
            read('categoryId'), read('oraclePolicyId'),
          ]);
          return {
            marketId: marketId as Hash, factory: factory as Address, closeTime: BigInt(closeTime as bigint | number), termsHash: termsHash as Hash,
            resolutionSourceHash: resolutionSourceHash as Hash, ancillaryDataHash: ancillaryDataHash as Hash,
            categoryId: Number(categoryId), oraclePolicyId: Number(oraclePolicyId),
          };
        },
      });
      // A unit not sent (beforeSend) keeps the run's skipped shape: its rows stay approved.
      results.push(outcome.status === 'skipped' ? { status: 'skipped', intentIds: outcome.intentIds, reason: outcome.error ?? '' } : outcome);
    }

    if (results.some((r) => r.status === 'published')) {
      clearMarketCache();
      clearChainMarketSnapshotCache();
    }
    return NextResponse.json({ approved: approved.length, units: units.length, results });
  } catch (error) {
    console.error('X Intents publish failed:', error);
    return NextResponse.json({ error: 'X Intents publish failed', message: error instanceof Error ? error.message.slice(0, 300) : String(error) }, { status: 500 });
  }
}

export async function GET(request: Request) { return run(request); }
export async function POST(request: Request) { return run(request); }
