import { NextResponse } from 'next/server';
import { createWalletClient, decodeEventLog, erc20Abi, http, keccak256, stringToHex, toBytes, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { arcChain, publicClient, ARCSIGNAL_ABI, ARCSIGNAL_ADDRESS } from '@/lib/contracts';
import { activeArcNetwork, resolveArcRpcUrl } from '@/lib/arc-network';
import {
} from '@/lib/contracts-v2';
import {
  fetchCryptoMarkets,
  fetchFreshCryptoPrices,
  type CryptoData,
} from '@/lib/coingecko';
import { fetchUpcomingFixtures } from '@/lib/apifootball';
import { generateCryptoAnalysis, generateFootballAnalysis } from '@/lib/gemini';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { isMarketAutomationEnabled, isV1WriteAllowed, V1_WRITES_DISABLED_REASON } from '@/lib/automation-policy';
import type { Hash } from 'viem';
import {
  assertFreshGenerationObservation,
  ORACLE_POLICY_VERSION,
} from '@/lib/oracle-policy';
import { upsertGeneratedMarketIndex } from '@/lib/indexed-markets';
import { clearChainMarketSnapshotCache } from '@/lib/market-source';
import { clearMarketCache } from '@/lib/markets';
import { checkV2SettlementReady, v2DisputeBond, v2OraclePolicyVersion } from '@/lib/v2-settlement-readiness';
import { creationTarget } from '@/lib/v2-creation-target';
import { ARCSIGNAL_FACTORY_V2_1_ABI } from '@/lib/contracts-v2_1';
import { ARC_USDC_ADDRESS } from '@/lib/v2_1-trade';
import {
  checkLiquidityBounds, intentFundingPlan, intentInitialLiquidity, RECEIPT_TIMEOUT_MS, shouldStartUnit,
} from '@/lib/x-intents-publish';
import { approvedDraftsToPublish, livePriceMap, markDraftFailed, markDraftPublished } from '@/lib/trend-drafts';
import { draftCriteria, draftQuestion, validateDraftIdea } from '@/lib/trend-drafts-shared';
import { generatePulse, storePulse } from '@/lib/x-pulse';

const CONTRACT_ADDRESS = ARCSIGNAL_ADDRESS;

const MARKET_CREATION_VERSION = process.env.ARCSIGNAL_MARKET_CREATION_VERSION;
const V2_METADATA_SCHEMA_VERSION = 1;
const V2_CATEGORY_VERSION = 1;
const V2_ORACLE_POLICY_ID = 1;
const V2_ORACLE_POLICY_VERSION = v2OraclePolicyVersion();
// The bond a disputer must post to challenge a proposed result (USDC, 6 decimals). Must be >= the
// oracle policy's minBond. Too low lets anyone freeze a market cheaply.
const V2_PROPOSER_BOND = v2DisputeBond();
const V2_ORACLE_REWARD = 0n;
/** Starting liquidity (6-decimal USDC) the operator seeds into each V2.1 crypto market; off (0) unless this is set. */
const CRYPTO_LIQUIDITY_SETTING = 'ARCSIGNAL_V2_CRYPTO_INITIAL_LIQUIDITY_USDC';
/** The public launch set: BTC, ETH and SOL, each with a 1-day (24h) and a 7-day question. */
const LAUNCH_SYMBOLS = ['BTC', 'ETH', 'SOL'];
const LAUNCH_TIMEFRAMES = ['24h', '7d'];

const V2_CATEGORY_IDS: Record<string, number> = {
  CRYPTO: 1,
  FOOTBALL: 2,
  SPORTS: 2,
  POLITICS: 3,
  TECHNOLOGY: 4,
  ECONOMICS: 5,
  CULTURE: 6,
};

type CryptoTimeframe = {
  label: '5m' | '15m' | '1h' | '4h' | '24h' | '7d';
  minutes: number;
};

type CryptoMarketJob = {
  coin: CryptoData;
  timeframe: CryptoTimeframe;
  threshold: number;
  resolutionTime: bigint;
  resolutionDate: string;
  question: string;
  marketId: string;
};

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function v2MarketId(legacyMarketId: string): Hash {
  return keccak256(toBytes(`arcsignal:v2:${legacyMarketId}`));
}

function commitmentHash(value: unknown): Hash {
  return keccak256(toBytes(stableJson(value)));
}

function predictionIsYes(analysis: unknown) {
  return typeof analysis === 'object'
    && analysis !== null
    && String((analysis as { prediction?: unknown }).prediction ?? '').toUpperCase() === 'YES';
}

// 120 s so a seeded market (approve, then create: two receipt waits) can start; the unit budget is checked per market.
export const maxDuration = 120;
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function resolutionTimestamp(hoursFromNow: number): bigint {
  return BigInt(Math.floor(Date.now() / 1000) + hoursFromNow * 3600);
}

export async function POST(req: Request) {
  const startedAt = Date.now();
  const authorization = authorizeCronRequest(req, { signing: true });
  if (!authorization.ok) return authorization.response;

  if (!isMarketAutomationEnabled(process.env.ENABLE_MARKET_AUTOMATION)) {
    return NextResponse.json({ error: 'Market automation is disabled' }, { status: 503 });
  }

  const privateKey = process.env.RESOLVER_PRIVATE_KEY;
  if (!privateKey || !/^0x[a-fA-F0-9]{64}$/.test(privateKey)) {
    return NextResponse.json({ error: 'RESOLVER_PRIVATE_KEY missing or invalid' }, { status: 500 });
  }

  let createOnV2 = Boolean(
    MARKET_CREATION_VERSION !== '1'
      && creationTarget() !== null,
  );
  // Never create a V2 market that cannot be settled. V1 is only a fallback where V1 writes are allowed.
  let v2Fallback: string | null = null;
  if (createOnV2) {
    const readiness = await checkV2SettlementReady({
      client: publicClient, factory: creationTarget()!.address,
      policyId: V2_ORACLE_POLICY_ID, policyVersion: V2_ORACLE_POLICY_VERSION,
      requireOracleFactory: creationTarget()!.generation === 'v2.1',
    });
    if (!readiness.ready) {
      createOnV2 = false;
      v2Fallback = `V2 creation skipped: ${readiness.reason}`;
      console.warn(v2Fallback);
    }
  }

  // Hard stop before any wallet is built: no V1 market is ever created unless V1 writes are allowed.
  if (!createOnV2 && !isV1WriteAllowed(process.env.ENABLE_V1_WRITES, activeArcNetwork.testnet)) {
    return NextResponse.json({
      created: [],
      skipped: true,
      reason: V1_WRITES_DISABLED_REASON,
      v2: v2Fallback,
    });
  }

  // V2 results are observed by the settle-v2 job, which runs on a ~5 minute schedule: allow the
  // policy maximum (300s) after close. V1 keeps its original 120s window.
  const observationDelaySeconds = createOnV2 ? 300 : 120;

  if (!activeArcNetwork.testnet && !createOnV2 && (!CONTRACT_ADDRESS || CONTRACT_ADDRESS === '0x0000000000000000000000000000000000000000')) {
    return NextResponse.json({
      error: 'ArcSignal contract address is missing on Arc Mainnet.',
    }, { status: 400 });
  }

  if (!createOnV2 && !/^0x[a-fA-F0-9]{40}$/.test(CONTRACT_ADDRESS)) {
    return NextResponse.json({ error: 'Contract address missing or invalid' }, { status: 500 });
  }

  const account = privateKeyToAccount(privateKey as `0x${string}`);
  if (createOnV2) {
    const creatorRole = await publicClient.readContract({
      address: creationTarget()!.address,
      abi: creationTarget()!.abi,
      functionName: 'MARKET_CREATOR_ROLE',
    });
    const canCreate = await publicClient.readContract({
      address: creationTarget()!.address,
      abi: creationTarget()!.abi,
      functionName: 'hasRole',
      args: [creatorRole, account.address],
    });
    if (!canCreate) {
      return NextResponse.json({ error: 'Resolver wallet does not have the V2 market creator role' }, { status: 503 });
    }
  } else {
    const contractOwner = await publicClient.readContract({
      address: CONTRACT_ADDRESS,
      abi: ARCSIGNAL_ABI,
      functionName: 'owner',
    });
    if (String(contractOwner).toLowerCase() !== account.address.toLowerCase()) {
      return NextResponse.json({ error: 'Resolver wallet is not the ArcSignal owner' }, { status: 503 });
    }
  }
  // Starting liquidity for new crypto markets. Fail closed: a bad value, or a value the factory would revert on, refuses
  // the whole run; it never falls back to 0 (that would publish markets nobody can trade).
  let cryptoLiquidity = 0n;
  if (createOnV2) {
    const configured = intentInitialLiquidity(process.env, CRYPTO_LIQUIDITY_SETTING);
    if (!configured.ok) return NextResponse.json({ error: configured.error }, { status: 503 });
    cryptoLiquidity = configured.amount;
    if (cryptoLiquidity > 0n) {
      const target = creationTarget()!;
      if (target.generation !== 'v2.1') {
        return NextResponse.json({ error: `${CRYPTO_LIQUIDITY_SETTING} needs V2.1 as the creation target` }, { status: 503 });
      }
      const [min, max] = await Promise.all([
        publicClient.readContract({ address: target.address, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'MIN_INITIAL_LIQUIDITY' }),
        publicClient.readContract({ address: target.address, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'maxInitialLiquidity' }),
      ]);
      const bounds = checkLiquidityBounds(cryptoLiquidity, { min: min as bigint, max: max as bigint }, CRYPTO_LIQUIDITY_SETTING);
      if (!bounds.ok) return NextResponse.json({ error: bounds.error, refused: 'initial liquidity' }, { status: 503 });
    }
  }
  const walletClient = createWalletClient({
    account,
    chain: arcChain,
    transport: http(resolveArcRpcUrl()),
  });

  const created: string[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];
  const indexWarnings: string[] = [];
  let totalCombinations = 0;
  const now = Math.floor(Date.now() / 1000);

  async function createConfiguredMarket(input: {
    legacyMarketId: string;
    category: string;
    question: string;
    analysis: Record<string, unknown>;
    resolutionTime: bigint;
    resolutionCriteria: string;
    /** USDC (6 decimals) pulled from the operator into the AMM at creation; V2.1 only. */
    initialLiquidity?: bigint;
  }) {
    const analysisJson = JSON.stringify(input.analysis);
    if (!createOnV2) {
      const hash: Hash = await walletClient.writeContract({
        account,
        chain: arcChain,
        address: CONTRACT_ADDRESS,
        abi: ARCSIGNAL_ABI,
        functionName: 'createMarket',
        args: [input.legacyMarketId, input.category, input.question, analysisJson, input.resolutionTime],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error(`createMarket transaction reverted: ${hash}`);
      const createdEvent = receipt.logs.some((log) => {
        try {
          const decoded = decodeEventLog({ abi: ARCSIGNAL_ABI, data: log.data, topics: log.topics });
          const args = decoded.args as { marketId?: string };
          return decoded.eventName === 'MarketCreated' && args.marketId === input.legacyMarketId;
        } catch {
          return false;
        }
      });
      if (!createdEvent) throw new Error(`MarketCreated event missing for ${input.legacyMarketId}`);
      return {
        marketId: input.legacyMarketId,
        hash,
        blockNumber: receipt.blockNumber,
        protocolVersion: 1 as const,
      };
    }

    const marketId = v2MarketId(input.legacyMarketId);
    const categoryId = V2_CATEGORY_IDS[input.category.toUpperCase()] ?? V2_CATEGORY_IDS.CRYPTO;
    const closeTime = input.resolutionTime;
    // V2 or V2.1 (NEXT_PUBLIC_ENABLE_V2_1): V2.1 adds the 15-minute trading cutoff and the 48 h arbitration window.
    const target = creationTarget()!;
    const timing = target.timing(closeTime, 'crypto');
    const voidAfter = timing.voidAfter;
    const termsHash = commitmentHash({
      marketId,
      question: input.question,
      category: input.category,
      resolutionCriteria: input.resolutionCriteria,
      resolutionTime: Number(input.resolutionTime),
      protocol: 'ArcSignal V2',
    });
    const resolutionSourceHash = commitmentHash({
      category: input.category,
      resolutionCriteria: input.resolutionCriteria,
      oracle: input.analysis.oracle ?? null,
    });
    const ancillaryJson = stableJson({
      marketId,
      question: input.question,
      category: input.category,
      resolutionCriteria: input.resolutionCriteria,
      resolutionTime: Number(input.resolutionTime),
      sourceHash: resolutionSourceHash,
    });
    if (toBytes(ancillaryJson).length > 4096) throw new Error(`Ancillary data too large for ${input.legacyMarketId}`);
    const ancillaryData = stringToHex(ancillaryJson);

    const hash: Hash = await walletClient.writeContract({
      account,
      chain: arcChain,
      address: creationTarget()!.address,
      abi: creationTarget()!.abi,
      functionName: 'createMarket',
      args: [{
        marketId,
        metadataSchemaVersion: V2_METADATA_SCHEMA_VERSION,
        categoryId,
        categoryVersion: V2_CATEGORY_VERSION,
        oraclePolicyId: V2_ORACLE_POLICY_ID,
        oraclePolicyVersion: V2_ORACLE_POLICY_VERSION,
        closeTime,
        liveness: timing.liveness,
        voidAfter,
        proposerBond: V2_PROPOSER_BOND,
        oracleReward: V2_ORACLE_REWARD,
        termsHash,
        resolutionSourceHash,
        ancillaryData,
        metadataURI: `arcsignal://v2/markets/${input.legacyMarketId}`,
        thesisPredictsYes: predictionIsYes(input.analysis),
        initialLiquidity: input.initialLiquidity ?? 0n,
        ...timing.extraParams,
      }],
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`createMarket transaction reverted: ${hash}`);
    let marketAddress: Address | undefined;
    const createdEvent = receipt.logs.some((log) => {
      try {
        const decoded = decodeEventLog({ abi: target.abi, data: log.data, topics: log.topics });
        const args = decoded.args as { marketId?: Hash; market?: Address };
        const matched = (decoded.eventName as string) === target.createdEvent
          && String(args.marketId).toLowerCase() === marketId.toLowerCase();
        if (matched) marketAddress = args.market;
        return matched;
      } catch {
        return false;
      }
    });
    if (!createdEvent || !marketAddress) throw new Error(`${target.createdEvent} event missing for ${input.legacyMarketId}`);
    return {
      marketId,
      hash,
      blockNumber: receipt.blockNumber,
      protocolVersion: 2 as const,
      contractAddress: marketAddress,
      categoryId,
      categoryVersion: V2_CATEGORY_VERSION,
      oraclePolicyId: V2_ORACLE_POLICY_ID,
      oraclePolicyVersion: V2_ORACLE_POLICY_VERSION,
      termsHash,
      resolutionSourceHash,
    };
  }

  // CRYPTO MARKETS
  try {
    // ARCSIGNAL_CRYPTO_LAUNCH_SET=true: exactly BTC, ETH and SOL, each with a 1-day and a 7-day question (6 markets).
    const launchSet = process.env.ARCSIGNAL_CRYPTO_LAUNCH_SET === 'true';
    const requiredSymbols = launchSet ? LAUNCH_SYMBOLS : ['BTC', 'ETH', 'SOL', 'XRP', 'SUI', 'AVAX'];
    let cryptoMarkets: CryptoData[] = [];
    let freshCryptoPrices: Awaited<ReturnType<typeof fetchFreshCryptoPrices>> = [];
    try {
      [cryptoMarkets, freshCryptoPrices] = await Promise.all([
        fetchCryptoMarkets(),
        fetchFreshCryptoPrices(),
      ]);
    } catch (e) {
      console.error('All live crypto price feeds failed:', e);
      throw new Error(`Live price feeds unavailable across all providers: ${e instanceof Error ? e.message : String(e)}`);
    }

    const marketsBySymbol = new Map(
      cryptoMarkets.map((coin) => [coin.symbol.toUpperCase(), coin]),
    );
    const freshPricesBySymbol = new Map(
      freshCryptoPrices.map((coin) => [coin.symbol.toUpperCase(), coin]),
    );
    if (cryptoMarkets.some((coin) => coin.price_source !== 'coingecko')) {
      throw new Error('CoinGecko is unavailable; refusing to create markets from a fallback oracle');
    }

    const selected: CryptoData[] = [];
    const observationCheckTime = Math.floor(Date.now() / 1000);
    for (const symbol of requiredSymbols) {
      const coin = marketsBySymbol.get(symbol);
      if (!coin) {
        errors.push(`[${symbol}] generation skipped: CoinGecko analysis data is missing`);
        continue;
      }
      const freshPrice = freshPricesBySymbol.get(symbol);
      if (!freshPrice) {
        errors.push(`[${symbol}] generation skipped: CoinGecko current-price observation is missing`);
        continue;
      }

      const generationCoin: CryptoData = {
        ...coin,
        current_price: freshPrice.current_price,
        price_source: freshPrice.price_source,
        price_observed_at: freshPrice.price_observed_at,
      };
      try {
        assertFreshGenerationObservation({
          provider: generationCoin.price_source,
          symbol: generationCoin.symbol,
          price: generationCoin.current_price,
          observedAt: generationCoin.price_observed_at,
        }, observationCheckTime);
        selected.push(generationCoin);
      } catch (error) {
        errors.push(
          `[${symbol}] generation skipped: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (selected.length === 0) {
      throw new Error('No fresh CoinGecko observations are available');
    }

    const url = new URL(req.url);
    let onlyTimeframe = url.searchParams.get('timeframe');
    if (!onlyTimeframe) {
      try {
        const body = await req.clone().json();
        onlyTimeframe = body?.timeframe;
      } catch {}
    }
    if (!onlyTimeframe) onlyTimeframe = '5m';

    const allTimeframes: CryptoTimeframe[] = [
      { label: '5m',  minutes: 5 },
      { label: '15m', minutes: 15 },
      { label: '1h',  minutes: 60 },
      { label: '4h',  minutes: 240 },
      { label: '24h', minutes: 1440 },
      { label: '7d',  minutes: 10_080 },
    ];

    // '7d' is only made by the launch set or an explicit ?timeframe=7d: 'all' keeps its old meaning (5m to 24h).
    const timeframes = launchSet
      ? allTimeframes.filter(t => LAUNCH_TIMEFRAMES.includes(t.label))
      : onlyTimeframe === 'all'
        ? allTimeframes.filter(t => t.label !== '7d')
        : allTimeframes.filter(t => t.label === onlyTimeframe);
    
    totalCombinations = selected.length * timeframes.length;

    function getPriceTarget(current: number, timeframe: string): number {
      const multipliers: Record<string, number> = {
        '5m':  1.000,
        '15m': 1.003,
        '1h':  1.010,
        '4h':  1.020,
        '24h': 1.035,
        '7d':  1.05,
      };
      const mult = multipliers[timeframe] ?? 1.015;
      const raw = current * mult;
      const magnitude = Math.pow(10, Math.floor(Math.log10(raw)) - 1);
      return Math.round(raw / magnitude) * magnitude;
    }

    function getSupportLevel(current: number): number {
      const raw = current * 0.997;
      const magnitude = Math.pow(10, Math.floor(Math.log10(raw)) - 1);
      return Math.round(raw / magnitude) * magnitude;
    }

    function getQuestion(symbol: string, threshold: number, timeframe: string): string {
      const fmt = (n: number) => n.toLocaleString('en-US');
      return `Will ${symbol} be at or above $${fmt(threshold)} at the end of the next ${timeframe === '7d' ? '7 days' : timeframe}?`;
    }

    function getResolutionCriteria(symbol: string, threshold: number, resolutionDate: string): string {
      const fmt = (n: number) => n.toLocaleString('en-US');
      return `Resolves YES if ${symbol}/USD on CoinGecko is at or above $${fmt(threshold)} at ${resolutionDate}; otherwise resolves NO.`;
    }

    const jobs: CryptoMarketJob[] = [];

    for (const coin of selected) {
      for (const timeframe of timeframes) {
        const symbolUpper = coin.symbol.toUpperCase();

        const target = getPriceTarget(coin.current_price, timeframe.label);
        const threshold = timeframe.label === '5m'
          ? getSupportLevel(coin.current_price)
          : target;
        const resolutionTime = BigInt(now + timeframe.minutes * 60);
        const resolutionDate = new Date(Number(resolutionTime) * 1000).toUTCString();
        const question = getQuestion(symbolUpper, threshold, timeframe.label);
        const marketId = `${symbolUpper}-PRICE-${timeframe.label}-${now}`;

        jobs.push({ coin, timeframe, threshold, resolutionTime, resolutionDate, question, marketId });
      }
    }

    if (jobs.length > 0) {
      console.log(`Generating ${jobs.length} crypto market analyses via Gemini in parallel...`);
      const analysisResults = await Promise.allSettled(
        jobs.map(async (job) => {
          const analysis = await generateCryptoAnalysis({
            question: job.question,
            resolutionCriteria: getResolutionCriteria(job.coin.symbol.toUpperCase(), job.threshold, job.resolutionDate),
            resolutionTime: job.resolutionDate,
            cryptoData: {
              id: job.coin.id,
              symbol: job.coin.symbol,
              current_price: job.coin.current_price,
              price_change_percentage_24h: job.coin.price_change_percentage_24h,
              market_cap: job.coin.market_cap,
              total_volume: job.coin.total_volume,
              high_24h: job.coin.high_24h,
              low_24h: job.coin.low_24h,
              target_price: job.threshold,
            },
          });
          return { job, analysis };
        })
      );

      // The factory pulls the liquidity from the operator with transferFrom (and gas comes out of the same USDC balance).
      // Returns why this market must be skipped, or null once the operator can fund it. A skip affects this market only.
      let jobsLeft = jobs.length;
      const fundCryptoMarket = async (remaining: number): Promise<string | null> => {
        const target = creationTarget()!;
        const [balance, allowance] = await Promise.all([
          publicClient.readContract({ address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] }),
          publicClient.readContract({ address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'allowance', args: [account.address, target.address] }),
        ]);
        const funding = intentFundingPlan({ amount: cryptoLiquidity, marketCount: 1, balance, allowance });
        if (!funding.ok) return funding.reason;
        if (!shouldStartUnit(startedAt, Date.now(), maxDuration, funding.needsApprove)) return 'time budget: run the job again';
        if (!funding.needsApprove) return null;
        // One approve covers this market and the ones still to come, so a run does not pay for an approve per market.
        const approveTotal = cryptoLiquidity * BigInt(Math.max(1, remaining));
        try {
          const approveHash = await walletClient.writeContract({
            address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'approve', args: [target.address, approveTotal],
          });
          const approval = await publicClient.waitForTransactionReceipt({ hash: approveHash, confirmations: 1, timeout: RECEIPT_TIMEOUT_MS });
          return approval.status === 'success' ? null : `USDC approve reverted: ${approveHash}`;
        } catch (error) {
          return `approve not confirmed: ${error instanceof Error ? error.message : String(error)}`.replace(/\s+/g, ' ').slice(0, 200);
        }
      };

      for (const res of analysisResults) {
        if (res.status === 'fulfilled') {
          const { job, analysis } = res.value;
          const analysisWithSubType = {
            ...analysis,
            subType: job.timeframe.label,
            oracle: {
              version: ORACLE_POLICY_VERSION,
              settlementModel: 'ai-agreement-v1',
              provider: 'coingecko',
              symbol: job.coin.symbol.toUpperCase(),
              targetPrice: job.threshold,
              comparator: 'gte',
              resolutionTimestamp: Number(job.resolutionTime),
              maxObservationDelaySeconds: observationDelaySeconds,
            },
          };
          const symbolUpper = job.coin.symbol.toUpperCase();

          try {
            if (cryptoLiquidity > 0n) {
              const skipReason = await fundCryptoMarket(jobsLeft);
              jobsLeft -= 1;
              if (skipReason) {
                skipped.push(`[${symbolUpper}] ${job.timeframe.label}: ${skipReason}`);
                continue;
              }
            }
            const creation = await createConfiguredMarket({
              legacyMarketId: job.marketId,
              category: 'CRYPTO',
              question: job.question,
              analysis: analysisWithSubType as Record<string, unknown>,
              resolutionTime: job.resolutionTime,
              resolutionCriteria: getResolutionCriteria(job.coin.symbol.toUpperCase(), job.threshold, job.resolutionDate),
              initialLiquidity: cryptoLiquidity,
            });
            created.push(`[V${creation.protocolVersion} CRYPTO] ${job.question} (Tx: ${creation.hash})`);
            if (process.env.DATABASE_URL || process.env.POSTGRES_URL) {
              try {
                await upsertGeneratedMarketIndex({
                  marketId: creation.marketId,
                  category: 'CRYPTO',
                  question: job.question,
                  analysisJson: JSON.stringify(analysisWithSubType),
                  resolutionTime: job.resolutionTime,
                  createdBlock: creation.blockNumber,
                  protocolVersion: creation.protocolVersion,
                  contractAddress: creation.contractAddress,
                  categoryId: creation.categoryId,
                  categoryVersion: creation.categoryVersion,
                  oraclePolicyId: creation.oraclePolicyId,
                  oraclePolicyVersion: creation.oraclePolicyVersion,
                  termsHash: creation.termsHash,
                  resolutionSourceHash: creation.resolutionSourceHash,
                });
              } catch (indexError) {
                indexWarnings.push(
                  `[${creation.marketId}] immediate index update failed: ${indexError instanceof Error ? indexError.message : String(indexError)}`,
                );
              }
            }
            await new Promise(r => setTimeout(r, 1200));
          } catch (err) {
            errors.push(`[${symbolUpper}] ${job.timeframe.label}: ${err instanceof Error ? err.message : String(err)}`);
          }
        } else {
          errors.push(`Gemini generation failed: ${res.reason}`);
        }
      }
    }
  } catch (err) {
    errors.push(`[CRYPTO] Price fetch failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // FOOTBALL MARKETS
  try {
    if (process.env.API_FOOTBALL_KEY) {
      const wcFixtures = await fetchUpcomingFixtures([1], 2026).catch(() => []);
      const fixtures = wcFixtures.length >= 3 ? wcFixtures : await fetchUpcomingFixtures().catch(() => []);
      const selected = fixtures.slice(0, 4);

      for (const fixture of selected) {
        const resolutionUnix = fixture.kickoffTime + 9000;
        const hoursFromNow = Math.max(1, Math.ceil((resolutionUnix - Date.now() / 1000) / 3600));
        const resolutionTime = resolutionTimestamp(hoursFromNow);
        const kickoffLabel = new Date(fixture.kickoffTime * 1000).toUTCString();
        const question = `Will ${fixture.homeTeam} beat ${fixture.awayTeam} on ${kickoffLabel}?`;
        const marketId = `MATCH-${fixture.fixtureId}-${now}`;

        try {
          const analysis = await generateFootballAnalysis({
            question,
            resolutionCriteria: `Resolves YES if ${fixture.homeTeam} wins at full time. Resolves NO if draw or ${fixture.awayTeam} wins.`,
            matchTime: kickoffLabel,
            fixtureData: {
              fixtureId: fixture.fixtureId,
              homeTeam: fixture.homeTeam,
              awayTeam: fixture.awayTeam,
              kickoffTime: kickoffLabel,
              round: fixture.round,
              leagueName: fixture.leagueName,
            },
          });
          const analysisWithOracle = {
            ...analysis,
            oracle: {
              version: ORACLE_POLICY_VERSION,
              settlementModel: 'ai-agreement-v1',
              provider: 'api-football',
              fixtureId: fixture.fixtureId,
              leagueId: fixture.leagueId,
              season: fixture.season,
              criterion: 'home-win-full-time',
              resolutionTimestamp: Number(resolutionTime),
            },
          };

          const creation = await createConfiguredMarket({
            legacyMarketId: marketId,
            category: 'FOOTBALL',
            question,
            analysis: analysisWithOracle as Record<string, unknown>,
            resolutionTime,
            resolutionCriteria: `Resolves YES if ${fixture.homeTeam} wins at full time. Resolves NO if draw or ${fixture.awayTeam} wins.`,
          });
          created.push(`[V${creation.protocolVersion} FOOTBALL] ${question} (Tx: ${creation.hash})`);
          if (process.env.DATABASE_URL || process.env.POSTGRES_URL) {
            try {
              await upsertGeneratedMarketIndex({
                marketId: creation.marketId,
                category: 'FOOTBALL',
                question,
                analysisJson: JSON.stringify(analysisWithOracle),
                resolutionTime,
                createdBlock: creation.blockNumber,
                protocolVersion: creation.protocolVersion,
                contractAddress: creation.contractAddress,
                categoryId: creation.categoryId,
                categoryVersion: creation.categoryVersion,
                oraclePolicyId: creation.oraclePolicyId,
                oraclePolicyVersion: creation.oraclePolicyVersion,
                termsHash: creation.termsHash,
                resolutionSourceHash: creation.resolutionSourceHash,
              });
            } catch (indexError) {
              indexWarnings.push(
                `[${creation.marketId}] immediate index update failed: ${indexError instanceof Error ? indexError.message : String(indexError)}`,
              );
            }
          }
        } catch (err) {
          errors.push(`[FOOTBALL] ${fixture.homeTeam} vs ${fixture.awayTeam}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  } catch (err) {
    errors.push(`[FOOTBALL] Fixtures generation skipped/failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // OPERATOR-APPROVED MARKETS FROM X TRENDS (drafted by Grok, approved by a human)
  if (process.env.ENABLE_TREND_DRAFTS === 'true' && (process.env.DATABASE_URL || process.env.POSTGRES_URL)) {
    try {
      const drafts = await approvedDraftsToPublish(3);
      if (drafts.length) {
        const prices = await livePriceMap();
        for (const draft of drafts) {
          try {
            // Re-check against the live price at publish time; the market may have moved since approval.
            const checked = validateDraftIdea(draft, prices);
            if (!checked.ok) throw new Error(`No longer valid: ${checked.reason}`);
            const resolutionTime = BigInt(Math.floor(Date.now() / 1000) + draft.horizonHours * 3600);
            const closesAt = new Date(Number(resolutionTime) * 1000);
            const question = draftQuestion(draft.symbol, draft.threshold, closesAt);
            const resolutionCriteria = draftCriteria(draft.symbol, draft.threshold, closesAt);
            const analysis = await generateCryptoAnalysis({
              question, resolutionCriteria, resolutionTime: closesAt.toUTCString(),
              cryptoData: { symbol: draft.symbol, current_price: prices[draft.symbol], target_price: draft.threshold, trend_reason_from_x: draft.reason },
            });
            const analysisWithOracle = {
              ...analysis,
              subType: 'x-trend',
              trendDraftId: draft.id,
              // Shown on the market as "Trending on X" so users know why it exists.
              trendReason: draft.reason,
              trendBuzz: draft.buzz,
              trendLean: draft.lean,
              trendPosts: draft.citations.filter((c) => c.kind === 'x').map((c) => c.url).slice(0, 3),
              oracle: {
                version: ORACLE_POLICY_VERSION, settlementModel: 'ai-agreement-v1', provider: 'coingecko', symbol: draft.symbol,
                targetPrice: draft.threshold, comparator: 'gte', resolutionTimestamp: Number(resolutionTime), maxObservationDelaySeconds: observationDelaySeconds,
              },
            };
            const creation = await createConfiguredMarket({
              legacyMarketId: `${draft.symbol}-XTREND-${draft.id.slice(0, 8)}-${now}`,
              category: 'CRYPTO', question, analysis: analysisWithOracle as Record<string, unknown>, resolutionTime, resolutionCriteria,
            });
            await upsertGeneratedMarketIndex({
              marketId: creation.marketId, category: 'CRYPTO', question, analysisJson: JSON.stringify(analysisWithOracle), resolutionTime,
              createdBlock: creation.blockNumber, protocolVersion: creation.protocolVersion, contractAddress: creation.contractAddress,
              categoryId: creation.categoryId, categoryVersion: creation.categoryVersion, oraclePolicyId: creation.oraclePolicyId,
              oraclePolicyVersion: creation.oraclePolicyVersion, termsHash: creation.termsHash, resolutionSourceHash: creation.resolutionSourceHash,
            }).catch((indexError) => indexWarnings.push(`[${creation.marketId}] index update failed: ${indexError instanceof Error ? indexError.message : String(indexError)}`));
            await markDraftPublished(draft.id, creation.marketId);
            // Seed X Pulse so the new market shows live X mood right away. Never blocks publishing.
            if (process.env.ENABLE_X_PULSE === 'true') {
              await generatePulse(creation.marketId, question, Number(resolutionTime)).then(storePulse)
                .catch((pulseError) => indexWarnings.push(`[${creation.marketId}] X Pulse seed failed: ${pulseError instanceof Error ? pulseError.message : String(pulseError)}`));
            }
            created.push(`[V${creation.protocolVersion} X-TREND] ${question} (Tx: ${creation.hash})`);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            await markDraftFailed(draft.id, message).catch(() => undefined);
            errors.push(`[X-TREND ${draft.symbol}] ${message}`);
          }
        }
      }
    } catch (err) {
      errors.push(`[X-TREND] skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (created.length > 0) {
    clearMarketCache();
    clearChainMarketSnapshotCache();
  }

  return NextResponse.json({
    created,
    skipped,
    errors,
    indexWarnings,
    v2Fallback,
    summary: `${created.length} created, ${skipped.length} skipped, ${errors.length} failed`,
    totalCombinations,
  });
}
