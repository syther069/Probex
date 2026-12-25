import { NextResponse } from 'next/server';
import { createPublicClient, createWalletClient, http, type Abi, type PublicClient } from 'viem';
import { authorizeCronRequest, cronSigner } from '@/lib/cron-auth';
import { arcChain } from '@/lib/contracts';
import { activeArcNetworkId, resolveArcRpcUrl } from '@/lib/arc-network';
import { ARCSIGNAL_FACTORY_V2_1_ABI, ARCSIGNAL_MARKET_V2_1_ABI, V2_1_NEW_EVENT_POLICY, V2_1_ORACLE_POLICY } from '@/lib/contracts-v2_1';
import { creationTarget } from '@/lib/v2-creation-target';
import { checkV2SettlementReady, v2OraclePolicyVersion } from '@/lib/v2-settlement-readiness';
import { chainPublishDeps, fundUnit, type PublisherChain } from '@/lib/market-publisher';
import { upsertGeneratedMarketIndex } from '@/lib/indexed-markets';
import { clearChainMarketSnapshotCache } from '@/lib/market-source';
import { clearMarketCache } from '@/lib/markets';
import { approvedIntentsToPublish, ladderMembers, livePriceIntents, markIntentsFailed, markIntentsFailedEach, markIntentsPublished } from '@/lib/x-intents-store';
import {
  buildIntentMarket, checkLiquidityBounds, creationParams, intentInitialLiquidity, planPublish, publishNetworkGuard, publishUnit, shouldStartUnit,
  X_INTENTS_PUBLISH_PAGE,
  X_INTENTS_PUBLISH_PER_RUN, type UnitResult,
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

  const signer = await cronSigner(authorization.network, 'resolver', publicClient);
  if (!signer.ok) return signer.response;
  const { account } = signer;

  try {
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
      event: { id: V2_1_ORACLE_POLICY.event.id, version: V2_1_NEW_EVENT_POLICY.version },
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

    const chain: PublisherChain = {
      client: publicClient as PublicClient, wallet: walletClient, account, factory: target.address,
      factoryAbi: ARCSIGNAL_FACTORY_V2_1_ABI as Abi, marketAbi: ARCSIGNAL_MARKET_V2_1_ABI as Abi, createdEvent: 'MarketCreatedV2_1', params: creationParams,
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
        // approve + createMarkets wait for two receipts; never start the pair unless both fit. The unit stays approved and
        // the next run retries it (publishUnit's marketById check).
        return fundUnit(chain, {
          amount: initialLiquidity, marketCount: unit.intents.length, timeForApprove: () => shouldStartUnit(startedAt, Date.now(), maxDuration, true),
        });
      };

      const outcome = await publishUnit(unit, {
        // `at` is a fresh clock read right before sending; null reconciles a market already on chain (audit 1.3).
        build: (intent, at) => buildIntentMarket(intent, at ?? new Date(), { target, initialLiquidity, reconcile: at === null }),
        now: () => new Date(),
        ...chainPublishDeps(chain),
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
