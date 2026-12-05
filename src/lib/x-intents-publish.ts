/**
 * X Intents publish (plan T7, spec docs/superpowers/specs/2026-12-05-x-intents-design.md §6, §7, §9): approved intents
 * become V2.1 markets on Arc testnet. The pure parts build the createMarket params the same way the market job does
 * (src/app/api/cron/generate/route.ts createConfiguredMarket: v2 market id, termsHash, resolutionSourceHash, ancillary
 * data); the route sends them with the factory's createMarkets batch, so a ladder is created in one transaction or not
 * at all. Nothing here reads the database or the chain.
 */
import { keccak256, stringToHex, toBytes, type Address, type Hash } from 'viem';
import { ORACLE_POLICY_VERSION, parseCryptoOracleSpec } from '@/lib/oracle-policy';
import { V2_1_ORACLE_POLICY } from '@/lib/contracts-v2_1';
import { creationTarget, type CreationTarget } from '@/lib/v2-creation-target';
import { v2DisputeBond, v2OraclePolicyVersion } from '@/lib/v2-settlement-readiness';
import type { ArcNetworkId } from '@/lib/arc-network';
import type { IntentCategory, XIntent } from '@/lib/x-intents-types';

/** Registry ids from script/DeployArcSignalV2_1.s.sol `_registerCategories`. */
export const INTENT_CATEGORY_IDS: Record<IntentCategory, number> = {
  CRYPTO: 1, SPORTS: 2, POLITICS: 3, TECHNOLOGY: 4, ECONOMICS: 5, CULTURE: 6,
};
/** Intents published per run (a ladder has at most 3 steps, so a whole ladder always fits). */
export const X_INTENTS_PUBLISH_PER_RUN = 3;
/** Rows read per run; a ladder cut off at the end of a full page waits for the next run. */
export const X_INTENTS_PUBLISH_PAGE = 12;
/** A market must still be open for at least this long after its trading cutoff when it is published. */
export const MIN_OPEN_SECONDS_AFTER_CUTOFF = 3_600;
/** Legacy id prefix: X Intent markets are recognisable in metadataURI and logs. */
export const X_INTENT_MARKET_PREFIX = 'XINTENT';
/** Arc testnet chain id (src/lib/arc-network.ts). Publishing is only ever allowed here (spec §9). */
export const ARC_TESTNET_CHAIN_ID = 5_042_002;
/** V2 crypto markets: the settle-v2 job observes the price up to 300 s after close (same as the market job). */
const PRICE_OBSERVATION_DELAY_SECONDS = 300;

const METADATA_SCHEMA_VERSION = 1;
const CATEGORY_VERSION = 1;
const ORACLE_REWARD = 0n;
const INITIAL_LIQUIDITY = 0n;
const MAX_ANCILLARY_BYTES = 4096;

export type PublishTarget = Pick<CreationTarget, 'generation' | 'timing'>;

export type IntentMarket = {
  intentId: string;
  legacyMarketId: string;
  marketId: Hash;
  question: string;
  category: IntentCategory;
  categoryId: number;
  categoryVersion: number;
  oraclePolicyId: number;
  oraclePolicyVersion: number;
  closeTime: bigint;
  liveness: bigint;
  voidAfter: bigint;
  tradingCutoff: bigint;
  proposerBond: bigint;
  resolutionCriteria: string;
  analysis: Record<string, unknown>;
  analysisJson: string;
  termsHash: Hash;
  resolutionSourceHash: Hash;
  ancillaryData: `0x${string}`;
  metadataURI: string;
  thesisPredictsYes: boolean;
};

export type BuildResult = { ok: true; market: IntentMarket } | { ok: false; error: string };

// Same canonical JSON and hashes as the market job (generate/route.ts), so commitments are built one way.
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
const v2MarketId = (legacyMarketId: string): Hash => keccak256(toBytes(`arcsignal:v2:${legacyMarketId}`));
const commitmentHash = (value: unknown): Hash => keccak256(toBytes(stableJson(value)));

/** Unix seconds. Price: the exact `deadlineTime`. Event and word_watch: 23:59:59 UTC on `deadline`. Null when invalid. */
export function intentCloseTime(intent: Pick<XIntent, 'kind' | 'deadline' | 'deadlineTime'>): number | null {
  const ms = intent.kind === 'price'
    ? (intent.deadlineTime ? Date.parse(intent.deadlineTime) : Number.NaN)
    : (/^\d{4}-\d{2}-\d{2}$/.test(intent.deadline) ? Date.parse(`${intent.deadline}T23:59:59Z`) : Number.NaN);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function resolutionCriteria(intent: XIntent): string {
  return `${intent.rule} If unclear: ${intent.ifUnclear} Source: ${intent.sourceName} (${intent.sourceUrl}).`;
}

function intentAnalysis(intent: XIntent, closeTime: number): Record<string, unknown> {
  const analysis: Record<string, unknown> = {
    source: 'x-intent',
    xIntent: {
      id: intent.id, kind: intent.kind, rule: intent.rule, ifUnclear: intent.ifUnclear, sourceName: intent.sourceName,
      sourceUrl: intent.sourceUrl, watchWord: intent.watchWord, xLean: intent.xLean, counterCase: intent.counterCase,
      venue: intent.venue, ladderId: intent.ladderId, ladderStep: intent.ladderStep, heatAtPublish: intent.heat,
      group: intent.group, citations: intent.citations,
    },
  };
  if (intent.kind === 'price') {
    // The normal crypto oracle spec, so the settle-v2 job settles it as a crypto market.
    analysis.oracle = {
      version: ORACLE_POLICY_VERSION, settlementModel: 'ai-agreement-v1', provider: 'coingecko',
      symbol: String(intent.symbol ?? '').toUpperCase(), targetPrice: intent.threshold, comparator: 'gte',
      resolutionTimestamp: closeTime, maxObservationDelaySeconds: PRICE_OBSERVATION_DELAY_SECONDS,
    };
  }
  return analysis;
}

/**
 * The createMarket params for one approved intent, or an error (never throws). Refuses: no V2.1 target, a bad
 * deadline, a market that would close less than 1 h after its trading cutoff, a price intent the crypto oracle
 * cannot settle, or ancillary data over 4096 bytes.
 */
export function buildIntentMarket(
  intent: XIntent,
  now: Date,
  options: { target: PublishTarget | null; disputeBond?: bigint; cryptoPolicyVersion?: number } = { target: creationTarget() },
): BuildResult {
  try {
    const target = options.target;
    if (!target || target.generation !== 'v2.1') return { ok: false, error: 'X Intents publish only on V2.1' };
    const close = intentCloseTime(intent);
    if (close === null) return { ok: false, error: `invalid deadline for a ${intent.kind} intent` };
    const categoryId = INTENT_CATEGORY_IDS[intent.category];
    if (!categoryId) return { ok: false, error: `unknown category ${intent.category}` };

    const isPrice = intent.kind === 'price';
    const closeTime = BigInt(close);
    const timing = target.timing(closeTime, isPrice ? 'crypto' : 'event');
    const tradingCutoff = timing.extraParams.tradingCutoff;
    if (tradingCutoff === undefined) return { ok: false, error: 'the creation target has no trading cutoff' };
    const nowSeconds = Math.floor(now.getTime() / 1000);
    if (close < nowSeconds + Number(tradingCutoff) + MIN_OPEN_SECONDS_AFTER_CUTOFF) {
      return { ok: false, error: 'closes too soon: under 1 h of trading left after the cutoff' };
    }

    const analysis = intentAnalysis(intent, close);
    const analysisJson = JSON.stringify(analysis);
    if (isPrice) {
      try { parseCryptoOracleSpec(analysisJson, close); } catch (error) {
        return { ok: false, error: `price intent cannot settle: ${error instanceof Error ? error.message : String(error)}` };
      }
    }

    const disputeBond = options.disputeBond ?? v2DisputeBond();
    const policy = isPrice
      ? { id: V2_1_ORACLE_POLICY.crypto.id, version: options.cryptoPolicyVersion ?? v2OraclePolicyVersion() }
      : { id: V2_1_ORACLE_POLICY.event.id, version: V2_1_ORACLE_POLICY.event.version };
    const proposerBond = isPrice || disputeBond >= V2_1_ORACLE_POLICY.event.minBond ? disputeBond : V2_1_ORACLE_POLICY.event.minBond;

    const legacyMarketId = `${X_INTENT_MARKET_PREFIX}-${intent.id}`;
    const marketId = v2MarketId(legacyMarketId);
    const criteria = resolutionCriteria(intent);
    const termsHash = commitmentHash({
      marketId, question: intent.question, category: intent.category, resolutionCriteria: criteria,
      resolutionTime: close, protocol: 'ArcSignal V2',
    });
    const resolutionSourceHash = commitmentHash({ category: intent.category, resolutionCriteria: criteria, oracle: analysis.oracle ?? null });
    const ancillaryJson = stableJson({
      marketId, question: intent.question, category: intent.category, resolutionCriteria: criteria,
      resolutionTime: close, sourceHash: resolutionSourceHash,
    });
    if (toBytes(ancillaryJson).length > MAX_ANCILLARY_BYTES) return { ok: false, error: 'ancillary data too large' };

    return {
      ok: true,
      market: {
        intentId: intent.id, legacyMarketId, marketId, question: intent.question, category: intent.category, categoryId,
        categoryVersion: CATEGORY_VERSION, oraclePolicyId: policy.id, oraclePolicyVersion: policy.version, closeTime,
        liveness: timing.liveness, voidAfter: timing.voidAfter, tradingCutoff, proposerBond, resolutionCriteria: criteria,
        analysis, analysisJson, termsHash, resolutionSourceHash, ancillaryData: stringToHex(ancillaryJson),
        metadataURI: `arcsignal://v2/markets/${legacyMarketId}`,
        // No AI thesis for X Intents: the flag records which way X leaned when it was published.
        thesisPredictsYes: intent.xLean > 0.5,
      },
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message.slice(0, 200) : String(error) };
  }
}

/** The tuple the V2.1 factory's createMarket / createMarkets takes. */
export function creationParams(m: IntentMarket) {
  return {
    marketId: m.marketId, metadataSchemaVersion: METADATA_SCHEMA_VERSION, categoryId: m.categoryId,
    categoryVersion: m.categoryVersion, oraclePolicyId: m.oraclePolicyId, oraclePolicyVersion: m.oraclePolicyVersion,
    closeTime: m.closeTime, liveness: m.liveness, voidAfter: m.voidAfter, proposerBond: m.proposerBond,
    oracleReward: ORACLE_REWARD, termsHash: m.termsHash, resolutionSourceHash: m.resolutionSourceHash,
    ancillaryData: m.ancillaryData, metadataURI: m.metadataURI, thesisPredictsYes: m.thesisPredictsYes,
    initialLiquidity: INITIAL_LIQUIDITY, tradingCutoff: m.tradingCutoff,
  };
}

/**
 * Spec §9: publishing is refused in code on mainnet, whatever X_INTENTS_ALLOW_PUBLISH_NETWORKS says. Testnet needs
 * the configured network, the configured chain id and the RPC's own chain id to all be Arc testnet, and the env
 * (default 'testnet') to list testnet.
 */
export function publishNetworkGuard(input: {
  networkId: ArcNetworkId;
  chainId: number;
  rpcChainId: number | null;
  allowNetworks: string | undefined;
}): { ok: true } | { ok: false; reason: string } {
  if (input.networkId !== 'testnet' || input.chainId !== ARC_TESTNET_CHAIN_ID) {
    return { ok: false, reason: 'X Intents publish only on Arc testnet; mainnet is refused in code (spec §9)' };
  }
  if (input.rpcChainId !== ARC_TESTNET_CHAIN_ID) {
    return { ok: false, reason: `the RPC reports chain ${input.rpcChainId ?? 'unknown'}, not Arc testnet` };
  }
  const allowed = (input.allowNetworks ?? 'testnet').split(',').map((s) => s.trim().toLowerCase());
  if (!allowed.includes('testnet')) return { ok: false, reason: 'X_INTENTS_ALLOW_PUBLISH_NETWORKS does not include testnet' };
  return { ok: true };
}

export type PublishUnit = { ladderId: string | null; intents: XIntent[] };

/**
 * Splits approved rows into units (a single intent, or every step of a ladder in step order) and keeps whole units
 * in order until `perRun` intents. A unit that does not fit stops the selection, so a ladder is never split and
 * keeps its place. When the page was full, a ladder at the end may continue on the next page, so it waits.
 */
export function selectPublishUnits(rows: XIntent[], opts: { perRun: number; pageFull: boolean }): PublishUnit[] {
  const units: PublishUnit[] = [];
  const byLadder = new Map<string, PublishUnit>();
  for (const row of rows) {
    if (!row.ladderId) { units.push({ ladderId: null, intents: [row] }); continue; }
    const existing = byLadder.get(row.ladderId);
    if (existing) { existing.intents.push(row); continue; }
    const unit = { ladderId: row.ladderId, intents: [row] };
    byLadder.set(row.ladderId, unit);
    units.push(unit);
  }
  for (const unit of byLadder.values()) unit.intents.sort((a, b) => (a.ladderStep ?? 0) - (b.ladderStep ?? 0));
  const last = units.at(-1);
  if (opts.pageFull && last?.ladderId && rows.at(-1)?.ladderId === last.ladderId) units.pop();

  const selected: PublishUnit[] = [];
  let count = 0;
  for (const unit of units) {
    if (count + unit.intents.length > opts.perRun) break;
    selected.push(unit);
    count += unit.intents.length;
  }
  return selected;
}

export type CreatedBatch = { hash: Hash; blockNumber: bigint; addresses: Map<string, Address> };

export type PublishDeps = {
  build: (intent: XIntent) => BuildResult;
  /** Sends every market of the unit in one createMarkets transaction; the map is keyed by lowercase market id. */
  createMarkets: (markets: IntentMarket[]) => Promise<CreatedBatch>;
  indexMarket: (market: IntentMarket, created: { blockNumber: bigint; contractAddress: Address }) => Promise<void>;
  markPublished: (intentId: string, marketId: string) => Promise<boolean>;
  markFailed: (intentId: string, error: string) => Promise<boolean>;
};

export type UnitResult = {
  status: 'published' | 'failed';
  intentIds: string[];
  marketIds: string[];
  hash?: Hash;
  error?: string;
  warnings: string[];
};

const shortError = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 200);

/**
 * Publishes one unit, all or nothing: every step is built first; if any cannot be built, or the batch transaction
 * fails, every step is marked failed and nothing (or nothing more) is on chain. Index errors are warnings only.
 */
export async function publishUnit(unit: PublishUnit, deps: PublishDeps): Promise<UnitResult> {
  const intentIds = unit.intents.map((i) => i.id);
  const warnings: string[] = [];
  const fail = async (error: string): Promise<UnitResult> => {
    for (const id of intentIds) await deps.markFailed(id, error).catch(() => false);
    return { status: 'failed', intentIds, marketIds: [], error, warnings };
  };

  const markets: IntentMarket[] = [];
  for (const intent of unit.intents) {
    const built = deps.build(intent);
    if (!built.ok) {
      return fail(unit.ladderId
        ? `ladder not published: step ${intent.ladderStep ?? '?'} ${built.error}`.slice(0, 200)
        : built.error.slice(0, 200));
    }
    markets.push(built.market);
  }

  let batch: CreatedBatch;
  try {
    batch = await deps.createMarkets(markets);
  } catch (error) {
    return fail(`createMarkets failed: ${shortError(error)}`.slice(0, 200));
  }
  const missing = markets.filter((m) => !batch.addresses.get(m.marketId.toLowerCase()));
  if (missing.length) return fail(`market created event missing for ${missing.map((m) => m.legacyMarketId).join(', ')}`.slice(0, 200));

  for (const market of markets) {
    const contractAddress = batch.addresses.get(market.marketId.toLowerCase())!;
    await deps.indexMarket(market, { blockNumber: batch.blockNumber, contractAddress })
      .catch((error) => warnings.push(`[${market.legacyMarketId}] index update failed: ${shortError(error)}`));
    const marked = await deps.markPublished(market.intentId, market.marketId).catch((error) => {
      warnings.push(`[${market.legacyMarketId}] on chain but not marked published: ${shortError(error)}`);
      return true;
    });
    if (!marked) warnings.push(`[${market.legacyMarketId}] on chain but the intent was no longer approved`);
  }
  return { status: 'published', intentIds, marketIds: markets.map((m) => m.marketId), hash: batch.hash, warnings };
}
