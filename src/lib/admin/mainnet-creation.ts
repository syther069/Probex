import { createPublicClient, createWalletClient, http, type Abi, type Address, type Hash, type PublicClient } from 'viem';
import { PROBEX_FACTORY_V3_ABI, PROBEX_MARKET_V3_ABI } from '@/lib/contracts-v3-abis';
import { V2_1_ORACLE_POLICY } from '@/lib/contracts-v2_1';
import { upsertGeneratedMarketIndex } from '@/lib/indexed-markets';
import { dailyLimitProblem, launchProblems, MAINNET_CREATION_FLAG, MAINNET_LIMITS, marketsStarted, V3_TARGET } from '@/lib/mainnet-launch';
import { chainPublishDeps, fundUnit, type PublisherChain } from '@/lib/market-publisher';
import { getNetwork } from '@/lib/networks';
import { getSigner, SignerRefused } from '@/lib/signer';
import { SETTLEMENT_ORACLE_V2_ABI } from '@/lib/settlement-oracle-abi';
import { checkV2SettlementReady } from '@/lib/v2-settlement-readiness';
import {
  buildIntentMarket, checkLiquidityBounds, creationParamsV3, intentMarketId, publishUnit, shouldStartUnit, type PublishDeps,
} from '@/lib/x-intents-publish';
import { markIntentsFailed, markIntentsPublished } from '@/lib/x-intents-store';
import type { XIntent } from '@/lib/x-intents-types';
import { creationPayloads } from './action-store';
import { ActionRefused, type Payload, type RunOutcome } from './action-types';

/**
 * Creates approved X Intents as V3 markets on Arc mainnet (mainnet plan 6.1, PR 12). Only the owner console reaches
 * this: the seed and the terms come from the payload the passkey signed, never from what a job reads later. Off unless
 * ENABLE_MAINNET_MARKET_CREATION=true, and the console refuses every action while mainnet is in prelaunch.
 */
const usdc = (units: bigint) => `${Number(units) / 1e6} USDC`;
const v3Id = (intentId: string) => intentMarketId(intentId, 'v3');
/** What is left of the 120 s function when the job starts an action at the end of RUN_BUDGET_MS (actions.ts). */
export const RUN_SECONDS = 90;

/** The mainnet factory with the separate market creator key (M3). Refuses before any network call when creation is off. */
async function openMainnet(): Promise<PublisherChain> {
  if (process.env[MAINNET_CREATION_FLAG] !== 'true') throw new ActionRefused(`${MAINNET_CREATION_FLAG} is not true`, 503);
  const { chain, rpcUrl, markets, status } = getNetwork('mainnet');
  // The console and the jobs refuse in prelaunch too. This is the last check before the key is read.
  if (status !== 'live') throw new ActionRefused('Arc mainnet is in prelaunch; no market can be created', 503);
  if (markets.version !== 'v3' || !markets.factory) throw new ActionRefused('The mainnet market factory is not configured', 503);
  const transport = http(rpcUrl, { retryCount: 2, retryDelay: 250, timeout: 8_000 });
  const client = createPublicClient({ chain, transport }) as PublicClient;
  // Also checks that this RPC really is chain 5042.
  const account = await getSigner('mainnet', 'creator', client).catch((error) => {
    throw error instanceof SignerRefused ? new ActionRefused(error.message, 503) : error;
  });
  return {
    client, account, wallet: createWalletClient({ chain, transport, account }), factory: markets.factory,
    factoryAbi: PROBEX_FACTORY_V3_ABI as Abi, marketAbi: PROBEX_MARKET_V3_ABI as Abi, createdEvent: 'MarketCreatedV3',
    params: creationParamsV3, readsEarlyClose: true, unclearSendIsUnknown: true,
  };
}

const isMarket = (address: Address | null | undefined) => Boolean(address) && !/^0x0{40}$/i.test(address!);

/** Why this deployment could not settle a market on this oracle, or null: the console needs both keys, with their roles on chain. */
async function settlerProblem(c: PublisherChain, oracle: Address): Promise<string | null> {
  try {
    const [proposer, resolver] = await Promise.all([getSigner('mainnet', 'proposer', c.client), getSigner('mainnet', 'resolver', c.client)]);
    const read = (functionName: string, args: unknown[] = []) => c.client.readContract({ address: c.factory, abi: c.factoryAbi, functionName, args }) as Promise<unknown>;
    const allowed = await c.client.readContract({ address: oracle, abi: SETTLEMENT_ORACLE_V2_ABI, functionName: 'proposer' });
    if (allowed.toLowerCase() !== proposer.address.toLowerCase()) return `The proposer key is ${proposer.address}, but the oracle accepts results only from ${allowed}`;
    if (!await read('hasRole', [await read('RESOLUTION_OPERATOR_ROLE'), resolver.address])) return 'The operator wallet does not have the resolution operator role, so results could not be requested';
    return null;
  } catch (error) {
    if (error instanceof SignerRefused) return `Results could not be settled from this deployment: ${error.message}`;
    throw error;
  }
}

/** Why these markets may not be sent right now, or null. Every limit is read fresh: the factory, the wallet, the queue. */
async function creationProblem(c: PublisherChain, intents: XIntent[], seed: bigint): Promise<string | null> {
  const read = (functionName: string, args: unknown[] = []) => c.client.readContract({ address: c.factory, abi: c.factoryAbi, functionName, args }) as Promise<unknown>;
  if (intents.length > MAINNET_LIMITS.marketsPerAction) return `One approval creates at most ${MAINNET_LIMITS.marketsPerAction} mainnet markets`;
  const count = BigInt(intents.length);
  const [role, paused, marketCap, protocolCap, maxSeed, minSeed, outstanding, balance, payloads] = await Promise.all([
    read('MARKET_CREATOR_ROLE'), read('globalExposurePaused'), read('maxMarketCollateral') as Promise<bigint>, read('maxProtocolCollateral') as Promise<bigint>,
    read('maxInitialLiquidity') as Promise<bigint>, read('MIN_INITIAL_LIQUIDITY') as Promise<bigint>, read('totalOutstandingCollateral') as Promise<bigint>,
    c.client.getBalance({ address: c.account.address }), creationPayloads('mainnet'),
  ]);
  if (!await read('hasRole', [role, c.account.address])) return 'The market creator wallet does not have the market creator role';
  if (paused) return 'Trading is paused on the factory, so no market can be created';
  if (marketCap > MAINNET_LIMITS.marketCap || protocolCap > MAINNET_LIMITS.protocolCap) {
    return `The factory caps (${usdc(marketCap)} per market, ${usdc(protocolCap)} in total) are above the approved launch limits`;
  }
  const bounds = checkLiquidityBounds(seed, { min: minSeed, max: maxSeed }, 'The seed');
  if (!bounds.ok) return bounds.error;
  if (outstanding + seed * count > protocolCap) return `The protocol cap has only ${usdc(protocolCap > outstanding ? protocolCap - outstanding : 0n)} left`;
  // Arc pays gas from the same USDC. The native balance is that USDC with 18 decimals.
  const needed = (seed + MAINNET_LIMITS.gasPerMarket) * count;
  if (balance / 1_000_000_000_000n < needed) return `The market creator wallet needs ${usdc(needed)} for this`;
  const daily = dailyLimitProblem(marketsStarted(payloads), intents.map((i) => v3Id(i.id)), seed);
  if (daily) return daily;
  for (const kind of new Set(intents.map((i) => (i.kind === 'price' ? 'crypto' as const : 'event' as const)))) {
    const { id, version } = V2_1_ORACLE_POLICY[kind];
    const ready = await checkV2SettlementReady({ client: c.client, factory: c.factory, policyId: id, policyVersion: version, requireOracleFactory: true, flag: 'ENABLE_X_INTENTS_SETTLE' });
    if (!ready.ready) return ready.reason;
    const problem = await settlerProblem(c, ready.oracle);
    if (problem) return problem;
  }
  return intents.length > 1 ? sizeProblem(c, intents) : null;
}

/**
 * Why these markets do not fit in one transaction, or null. The network measures them without the seed, which needs an
 * approval first. A single market always fits.
 */
async function sizeProblem(c: PublisherChain, intents: XIntent[]): Promise<string | null> {
  const markets = intents.flatMap((i) => {
    const built = buildIntentMarket(i, new Date(), { target: V3_TARGET, initialLiquidity: 0n });
    return built.ok ? [c.params(built.market)] : [];
  });
  if (markets.length < intents.length) return null; // The build step says why, step by step.
  const tooLarge = `These ${intents.length} markets are too large for one transaction on Arc`;
  try {
    const gas = await c.client.estimateContractGas({ account: c.account, address: c.factory, abi: c.factoryAbi, functionName: 'createMarkets', args: [markets] });
    return gas + MAINNET_LIMITS.seedGas * BigInt(intents.length) > MAINNET_LIMITS.txGas ? tooLarge : null;
  } catch (error) {
    return /out of gas|gas required exceeds|gas limit/i.test(error instanceof Error ? error.message : '') ? tooLarge : 'A test run of this creation failed on Arc; try again';
  }
}

/**
 * Refuses at prepare and again before the draft is approved, so a limit or an empty wallet leaves the draft as it is.
 * Markets that are already on chain only need recording, so nothing that guards a new transaction applies to them.
 */
export async function assertCanCreate(intents: XIntent[], seed: bigint): Promise<{ creator: Address; onChain: boolean }> {
  const c = await openMainnet();
  const found = await chainPublishDeps(c).lookupMarkets(intents.map((i) => v3Id(i.id)));
  const onChain = intents.every((i) => isMarket(found.get(v3Id(i.id).toLowerCase())));
  const problem = onChain ? null : await creationProblem(c, intents, seed);
  if (problem) throw new ActionRefused(problem, 503);
  return { creator: c.account.address, onChain };
}

/** Whether the factory already has this market. Reads only, with no key. Throws when Arc cannot be asked. */
export async function isOnArc(marketId: string): Promise<boolean> {
  const { chain, rpcUrl, markets } = getNetwork('mainnet');
  if (!markets.factory) return false;
  const client = createPublicClient({ chain, transport: http(rpcUrl, { retryCount: 2, retryDelay: 250, timeout: 8_000 }) }) as PublicClient;
  return isMarket(await client.readContract({ address: markets.factory, abi: PROBEX_FACTORY_V3_ABI as Abi, functionName: 'marketById', args: [marketId] }) as Address);
}

/** Where the rows come from: the rules they must pass, how their result is stored, and the words the owner reads. */
type RowSource = {
  problems: (intent: XIntent) => string[];
  markPublished: PublishDeps['markPublished'];
  markFailed: PublishDeps['markFailed'];
  notCreated: string;
  /** What the owner presses to try again or to check. */
  again: string;
};
const chainId = () => getNetwork('mainnet').chainId;
const APPROVED_INTENTS: RowSource = {
  problems: launchProblems,
  markPublished: (entries) => markIntentsPublished(chainId(), entries),
  markFailed: (ids, error) => markIntentsFailed(chainId(), ids, error),
  notCreated: 'Approved, but not created', again: 'Use Create market under Approved',
};

/** Sends one createMarkets for these approved rows, exactly as signed, or says why not. `started` is when the run began, checks included. */
export async function createSigned(
  intents: XIntent[], payload: Payload, sent: (hash: string) => Promise<void>, started: number, source: RowSource = APPROVED_INTENTS,
): Promise<RunOutcome> {
  const seed = BigInt(String(payload.seedUnits));
  const signed = new Map((payload.markets as { intentId: string; termsHash: string }[]).map((m) => [m.intentId, m.termsHash]));
  if (intents.length !== signed.size) throw new ActionRefused('The approved steps are not the ones you confirmed');
  const c: PublisherChain = { ...await openMainnet(), onSent: (hash: Hash) => sent(hash) };
  const result = await publishUnit({ ladderId: intents[0].ladderId, intents }, {
    ...chainPublishDeps(c),
    marketId: v3Id,
    now: () => new Date(),
    build: (intent, now) => {
      const built = buildIntentMarket(intent, now ?? new Date(), { target: V3_TARGET, initialLiquidity: seed, reconcile: now === null });
      if (built.ok && built.market.termsHash !== signed.get(intent.id)) return { ok: false, error: 'the terms are not the ones you confirmed' };
      const problems = now ? source.problems(intent) : [];
      return problems.length ? { ok: false, error: problems.join('; ') } : built;
    },
    beforeSend: async () => await creationProblem(c, intents, seed)
      ?? await fundUnit(c, {
        amount: seed, marketCount: intents.length, gasReserve: MAINNET_LIMITS.gasPerMarket * BigInt(intents.length),
        timeForApprove: () => shouldStartUnit(started, Date.now(), RUN_SECONDS, true),
      })
      ?? (shouldStartUnit(started, Date.now(), RUN_SECONDS) ? null : 'it ran out of time'),
    indexMarket: (m, created) => upsertGeneratedMarketIndex({
      marketId: m.marketId, category: m.category, question: m.question, analysisJson: m.analysisJson, resolutionTime: m.closeTime,
      createdBlock: created.blockNumber, protocolVersion: 2, contractAddress: created.contractAddress, categoryId: m.categoryId,
      categoryVersion: m.categoryVersion, oraclePolicyId: m.oraclePolicyId, oraclePolicyVersion: m.oraclePolicyVersion,
      termsHash: m.termsHash, resolutionSourceHash: m.resolutionSourceHash,
    }),
    markPublished: source.markPublished,
    markFailed: source.markFailed,
  });
  const notes = result.warnings.length ? ` Warnings: ${result.warnings.join('; ')}` : '';
  switch (result.status) {
    case 'published': return { status: 'done', message: `${intents.length} market${intents.length === 1 ? '' : 's'} on Arc mainnet.${notes}` };
    case 'skipped': return { status: 'failed', message: `${source.notCreated}: ${result.error}. ${source.again} to try again.` };
    case 'unknown': return { status: 'unknown', message: `${result.error}. ${source.again} to check again: it never creates a second one.${notes}` };
    default: return { status: 'failed', message: `Not created: ${result.error}${notes}` };
  }
}
