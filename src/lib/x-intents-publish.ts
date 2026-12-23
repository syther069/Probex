/**
 * X Intents publish (plan T7, spec docs/superpowers/specs/2026-12-05-x-intents-design.md §6, §7, §9): approved intents
 * become V2.1 markets on Arc testnet. The pure parts build the createMarket params the same way the market job does
 * (src/app/api/cron/generate/route.ts createConfiguredMarket: v2 market id, termsHash, resolutionSourceHash, ancillary
 * data); the route sends them with the factory's createMarkets batch, so a ladder is created in one transaction or not
 * at all. Nothing here reads the database or the chain.
 */
import { outcomeWindowProblem } from '@/lib/x-intents-window';
import { keccak256, stringToHex, toBytes, type Address, type Hash } from 'viem';
import { ORACLE_POLICY_VERSION, parseCryptoOracleSpec } from '@/lib/oracle-policy';
import { V2_1_ORACLE_POLICY } from '@/lib/contracts-v2_1';
import { creationTarget, type CreationTarget } from '@/lib/v2-creation-target';
import { v2DisputeBond, v2OraclePolicyVersion } from '@/lib/v2-settlement-readiness';
import type { ArcNetworkId } from '@/lib/arc-network';
import { priceTwinKey } from '@/lib/x-intents-equivalence';
import { priceTermsConflicts } from '@/lib/x-intents-source-terms';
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
/**
 * Static fallback for the factory's public constant MIN_INITIAL_LIQUIDITY (ArcSignalFactoryV2_1.sol:34): the factory
 * reverts when 0 < initialLiquidity <= this (6-decimal units). The publish run reads the real value on chain
 * (checkLiquidityBounds); this copy only keeps the env parser self-contained.
 */
const MIN_INITIAL_LIQUIDITY_UNITS = 1_000n;
/**
 * Upper SANITY bound only (1000 USDC, the testnet deploy config). The authority is the factory's immutable
 * maxInitialLiquidity (ArcSignalFactoryV2_1.sol:43), read on chain once per publish run (checkLiquidityBounds).
 */
const MAX_INITIAL_LIQUIDITY_UNITS = 1_000_000_000n;
/** Arc pays gas from the same USDC balance, so the operator keeps this much (0.05 USDC) on top of the liquidity. */
const GAS_RESERVE_UNITS = 50_000n;
const MAX_ANCILLARY_BYTES = 4096;

export type PublishTarget = { generation: CreationTarget['generation'] | 'v3'; timing: CreationTarget['timing'] };

/** What each generation writes on chain for good: the V2.1 strings are pinned, V3 (mainnet) carries the Probex name (C7). */
const GENERATION = {
  'v2.1': { idPrefix: 'arcsignal:v2:', protocol: 'ArcSignal V2', uri: 'arcsignal://v2/markets/' },
  v3: { idPrefix: 'probex:v3:', protocol: 'Probex V3', uri: 'probex://v3/markets/' },
} as const;
type Generation = keyof typeof GENERATION;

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
  /** USDC (6 decimals) the operator seeds into the AMM when the market is created; 0n means none. */
  initialLiquidity: bigint;
  /** V3 only (C3): whether the operator may close trading before closeTime. Event markets only. */
  allowsEarlyClose?: boolean;
};

export type BuildResult = { ok: true; market: IntentMarket } | { ok: false; error: string };

/**
 * X_INTENTS_INITIAL_LIQUIDITY_USDC (decimal USDC per published market) in 6-decimal units. Unset, empty or 0 is 0n.
 * Invalid values are errors, never 0: publishing must refuse rather than quietly create markets nobody can trade.
 */
export function intentInitialLiquidity(
  env: NodeJS.ProcessEnv = process.env,
  /** Other jobs (the crypto market job) reuse the parser with their own setting name. */
  name = 'X_INTENTS_INITIAL_LIQUIDITY_USDC',
): { ok: true; amount: bigint } | { ok: false; error: string } {
  const raw = (env[name] ?? '').trim();
  if (!raw) return { ok: true, amount: 0n };
  const match = /^(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match) return { ok: false, error: `${name} must be a plain decimal USDC amount such as 5 or 0.5` };
  const fraction = match[2] ?? '';
  if (fraction.length > 6) return { ok: false, error: `${name} has more than 6 decimals` };
  const amount = BigInt(match[1]) * 1_000_000n + BigInt(fraction.padEnd(6, '0') || '0');
  if (amount === 0n) return { ok: true, amount: 0n };
  if (amount <= MIN_INITIAL_LIQUIDITY_UNITS) return { ok: false, error: `${name} must be above 0.001 USDC (the factory minimum), or 0 for none` };
  if (amount > MAX_INITIAL_LIQUIDITY_UNITS) return { ok: false, error: `${name} must be at most 1000 USDC (the factory maximum)` };
  return { ok: true, amount };
}

/**
 * Whether the operator can fund a unit's liquidity: the factory pulls amount x markets from the operator with
 * transferFrom, and gas comes out of the same USDC balance. Short balance (below total + gas reserve) skips the unit (not the intent's fault); short allowance needs an approve first.
 */
export function intentFundingPlan(input: { amount: bigint; marketCount: number; balance: bigint; allowance: bigint; gasReserve?: bigint }):
  { ok: true; total: bigint; needsApprove: boolean } | { ok: false; reason: string } {
  const total = input.amount * BigInt(input.marketCount);
  if (total === 0n) return { ok: true, total, needsApprove: false };
  if (input.balance < total + (input.gasReserve ?? GAS_RESERVE_UNITS)) return { ok: false, reason: 'operator USDC below liquidity for this unit' };
  return { ok: true, total, needsApprove: input.allowance < total };
}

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
/** The market id of an intent: fixed by its id alone, so a retry can ask the factory before building anything. */
export const intentMarketId = (intentId: string, generation: Generation = 'v2.1'): Hash =>
  keccak256(toBytes(`${GENERATION[generation].idPrefix}${X_INTENT_MARKET_PREFIX}-${intentId}`));
const commitmentHash = (value: unknown): Hash => keccak256(toBytes(stableJson(value)));

/**
 * Unix seconds. Price: the exact `deadlineTime`. Event and word_watch: the `deadlineTime` when it falls on the `deadline`
 * date (a scheduled release: trading stops before the answer is public), else 23:59:59 UTC on `deadline`. Null when invalid.
 */
export function intentCloseTime(intent: Pick<XIntent, 'kind' | 'deadline' | 'deadlineTime'>): number | null {
  const endOfDay = () => (/^\d{4}-\d{2}-\d{2}$/.test(intent.deadline) ? Date.parse(`${intent.deadline}T23:59:59Z`) : Number.NaN);
  const timed = (): number => {
    const t = intent.deadlineTime ? Date.parse(intent.deadlineTime) : Number.NaN;
    return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === intent.deadline ? t : Number.NaN;
  };
  const ms = intent.kind === 'price'
    ? (intent.deadlineTime ? Date.parse(intent.deadlineTime) : Number.NaN)
    : (Number.isFinite(timed()) ? timed() : endOfDay());
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/** True when an event or Word Watch intent closes at a set time on its deadline date (a scheduled release), not at the end of the day. */
const closesAtRelease = (intent: Pick<XIntent, 'kind' | 'deadline' | 'deadlineTime'>) =>
  intent.kind !== 'price' && intentCloseTime(intent) !== Date.parse(`${intent.deadline}T23:59:59Z`) / 1000;

function resolutionCriteria(intent: XIntent, allowsEarlyClose = false): string {
  const release = closesAtRelease(intent)
    ? ' Trading closes at the scheduled release time; the result is read from the source after the release.'
    : '';
  const early = allowsEarlyClose ? ' Trading can be closed early if the result is published before the close time.' : '';
  return `${intent.rule} If unclear: ${intent.ifUnclear}${release}${early} Source: ${intent.sourceName} (${intent.sourceUrl}).`;
}

/** The lean when it came from an adequate sample; null when unknown, thin, unavailable or stale. */
function trustedLean(intent: Pick<XIntent, 'xLean' | 'xLeanState'>): number | null {
  return intent.xLeanState === 'available' && intent.xLean !== null ? intent.xLean : null;
}

function intentAnalysis(intent: XIntent, closeTime: number): Record<string, unknown> {
  const analysis: Record<string, unknown> = {
    source: 'x-intent',
    xIntent: {
      id: intent.id, kind: intent.kind, rule: intent.rule, ifUnclear: intent.ifUnclear, sourceName: intent.sourceName,
      // The lean only as a number when it is trustworthy; xLeanState says why it is missing (never a made-up 0.5).
      sourceUrl: intent.sourceUrl, watchWord: intent.watchWord, xLean: trustedLean(intent), xLeanState: intent.xLeanState,
      counterCase: intent.counterCase,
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
  options: {
    target: PublishTarget | null; disputeBond?: bigint; cryptoPolicyVersion?: number; initialLiquidity?: bigint;
    /**
     * The market is already on chain (a retry found it): build the same params for indexing, without the time and wording
     * checks that only decide whether a new market may be created.
     */
    reconcile?: boolean;
  } = { target: creationTarget() },
): BuildResult {
  try {
    const target = options.target;
    if (!target || target.generation === 'v2') return { ok: false, error: 'X Intents publish only on V2.1 or V3' };
    const v3 = target.generation === 'v3';
    const labels = GENERATION[target.generation];
    let initialLiquidity = options.initialLiquidity;
    if (initialLiquidity === undefined) {
      const configured = intentInitialLiquidity();
      if (!configured.ok) return { ok: false, error: configured.error };
      initialLiquidity = configured.amount;
    }
    const close = intentCloseTime(intent);
    if (close === null) return { ok: false, error: `invalid deadline for a ${intent.kind} intent` };
    // The outcome window is checked again right before creation and on every retry, so an approval that waited too
    // long (a 24-hour minimum can be crossed while a draft waits for review) fails here.
    const windowIssue = options.reconcile ? null : outcomeWindowProblem(close * 1000, now.getTime());
    if (windowIssue) return { ok: false, error: `outside the outcome window: ${windowIssue}` };
    const categoryId = INTENT_CATEGORY_IDS[intent.category];
    if (!categoryId) return { ok: false, error: `unknown category ${intent.category}` };

    const isPrice = intent.kind === 'price';
    // The crypto oracle reads one asset, at or above one threshold, from CoinGecko, at one UTC moment: a title or rule
    // that says otherwise would settle against what traders read. Skipped only when reconciling a market already created.
    if (isPrice && !options.reconcile) {
      const conflicts = priceTermsConflicts(intent);
      if (conflicts.length) return { ok: false, error: `price terms disagree with the oracle: ${conflicts.join('; ')}`.slice(0, 300) };
    }
    const closeTime = BigInt(close);
    const timing = target.timing(closeTime, isPrice ? 'crypto' : 'event');
    const tradingCutoff = timing.extraParams.tradingCutoff;
    if (tradingCutoff === undefined) return { ok: false, error: 'the creation target has no trading cutoff' };
    const nowSeconds = Math.floor(now.getTime() / 1000);
    if (!options.reconcile && close < nowSeconds + Number(tradingCutoff) + MIN_OPEN_SECONDS_AFTER_CUTOFF) {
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
    // V3 registers the same policy ids as V2.1, both at version 1 (script/DeployProbexV3.s.sol _registerPolicies).
    const policy = isPrice
      ? { id: V2_1_ORACLE_POLICY.crypto.id, version: v3 ? V2_1_ORACLE_POLICY.crypto.version : options.cryptoPolicyVersion ?? v2OraclePolicyVersion() }
      : { id: V2_1_ORACLE_POLICY.event.id, version: V2_1_ORACLE_POLICY.event.version };
    const proposerBond = isPrice || disputeBond >= V2_1_ORACLE_POLICY.event.minBond ? disputeBond : V2_1_ORACLE_POLICY.event.minBond;

    const legacyMarketId = `${X_INTENT_MARKET_PREFIX}-${intent.id}`;
    const marketId = intentMarketId(intent.id, target.generation);
    const allowsEarlyClose = v3 && !isPrice;
    const criteria = resolutionCriteria(intent, allowsEarlyClose);
    const termsHash = commitmentHash({
      marketId, question: intent.question, category: intent.category, resolutionCriteria: criteria,
      resolutionTime: close, protocol: labels.protocol,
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
        metadataURI: `${labels.uri}${legacyMarketId}`,
        // No AI thesis for X Intents: the flag records which way X leaned when it was published (no trusted lean: false).
        thesisPredictsYes: (trustedLean(intent) ?? 0) > 0.5,
        initialLiquidity,
        ...(v3 ? { allowsEarlyClose } : {}),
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
    initialLiquidity: m.initialLiquidity, tradingCutoff: m.tradingCutoff,
  };
}

/** The V3 tuple: V2.1 plus allowsEarlyClose, set per market at creation (C3). */
export function creationParamsV3(m: IntentMarket) {
  return { ...creationParams(m), allowsEarlyClose: m.allowsEarlyClose === true };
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

/**
 * One publish unit. `incomplete` is set when the ladder's stored members are not exactly these approved steps 1..n:
 * such a unit never sends a transaction; it is reconciled when every step is already on chain, otherwise failed whole.
 */
export type PublishUnit = { ladderId: string | null; intents: XIntent[]; incomplete?: string };

/** Every stored row of a ladder (any status), from ladderMembers in the store. */
export type LadderMember = { id: string; ladderStep: number | null; status: string };

/**
 * Splits approved rows into units (a single intent, or every step of a ladder in step order) and keeps whole units
 * in order until `perRun` intents. A unit that does not fit stops the selection, so a ladder is never split and
 * keeps its place. When the page was full, a ladder at the end may continue on the next page, so it waits.
 */
/**
 * Approved price intents that would be a second market with the same coin, threshold and time: a twin of a published
 * intent, or the later of two approved twins (rows come oldest decision first). The market id comes from the intent id,
 * so the chain itself would accept the copy. Returns intent id to reason.
 */
export function priceTwinsToFail(approved: XIntent[], published: XIntent[]): Map<string, string> {
  const taken = new Map<string, string>();
  for (const p of published) {
    const key = priceTwinKey(p);
    if (key && !taken.has(key)) taken.set(key, `published intent ${p.id}`);
  }
  const fails = new Map<string, string>();
  for (const a of approved) {
    const key = priceTwinKey(a);
    if (!key) continue;
    const other = taken.get(key);
    if (other && other !== `published intent ${a.id}`) fails.set(a.id, `duplicate: same coin, threshold and time as ${other}`);
    else if (!other) taken.set(key, `approved intent ${a.id}`);
  }
  return fails;
}

/**
 * What one publish run does with a page of approved rows (oldest decision first). Units are grouped from the whole page,
 * so the page boundary is the real one: a ladder that may continue on the next page waits. A unit with any duplicate
 * step is never published, in part or whole: every step is reported (the duplicate with its twin, the others as
 * "ladder not published"). Duplicate units take no publish slot.
 */
export function planPublish(
  approved: XIntent[], published: XIntent[], opts: { perRun: number; page: number; members?: Map<string, LadderMember[]> },
): { units: PublishUnit[]; duplicates: { intentId: string; reason: string }[] } {
  const twins = priceTwinsToFail(approved, published);
  const duplicates: { intentId: string; reason: string }[] = [];
  const clean: PublishUnit[] = [];
  for (const grouped of groupUnits(approved, approved.length >= opts.page)) {
    const unit = opts.members ? withMembership(grouped, opts.members) : grouped;
    if (!unit) continue; // an approved step is on a later page: the ladder waits
    const dupSteps = unit.intents.filter((i) => twins.has(i.id));
    if (!dupSteps.length) { clean.push(unit); continue; }
    const first = dupSteps[0];
    for (const i of unit.intents) {
      duplicates.push({
        intentId: i.id,
        reason: twins.get(i.id) ?? `ladder not published: step ${first.ladderStep ?? '?'} is a duplicate (${twins.get(first.id)})`.slice(0, 200),
      });
    }
  }
  return { units: takeUnits(clean, opts.perRun), duplicates };
}

/**
 * Pre-live audit 1.2: a ladder is published only when its stored members are exactly the approved steps 1..n (n >= 2).
 * Null when an approved member is missing from this page (it waits). Otherwise the unit, marked `incomplete` when a member
 * is in another status or the steps are not 1..n, so it is never published as a shorter ladder.
 */
function withMembership(unit: PublishUnit, members: Map<string, LadderMember[]>): PublishUnit | null {
  if (!unit.ladderId) return unit;
  const stored = members.get(unit.ladderId) ?? unit.intents.map((i) => ({ id: i.id, ladderStep: i.ladderStep, status: i.status }));
  const onPage = new Set(unit.intents.map((i) => i.id));
  const others = stored.filter((m) => !onPage.has(m.id));
  if (others.some((m) => m.status === 'approved')) return null;
  const other = others.sort((a, b) => (a.ladderStep ?? 0) - (b.ladderStep ?? 0))[0];
  if (other) return { ...unit, incomplete: `ladder incomplete: step ${other.ladderStep ?? '?'} is ${other.status}` };
  const steps = unit.intents.map((i) => i.ladderStep ?? 0);
  if (steps.length < 2 || steps.some((n, k) => n !== k + 1)) {
    return { ...unit, incomplete: `ladder incomplete: steps ${steps.join(', ')} are not a whole ladder` };
  }
  return unit;
}

/** Rows as units (a single intent, or every step of a ladder in step order); with `pageFull`, a trailing ladder waits. */
function groupUnits(rows: XIntent[], pageFull: boolean): PublishUnit[] {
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
  if (pageFull && last?.ladderId && rows.at(-1)?.ladderId === last.ladderId) units.pop();
  return units;
}

/** Whole units in order until `perRun` intents; a unit that does not fit stops the selection (it keeps its place). */
function takeUnits(units: PublishUnit[], perRun: number): PublishUnit[] {
  const selected: PublishUnit[] = [];
  let count = 0;
  for (const unit of units) {
    if (count + unit.intents.length > perRun) break;
    selected.push(unit);
    count += unit.intents.length;
  }
  return selected;
}

export function selectPublishUnits(rows: XIntent[], opts: { perRun: number; pageFull: boolean }): PublishUnit[] {
  return takeUnits(groupUnits(rows, opts.pageFull), opts.perRun);
}

export type CreatedBatch = { hash: Hash; blockNumber: bigint; addresses: Map<string, Address> };

/** Thrown by createMarkets when the transaction was sent but its outcome is unknown (receipt wait failed). */
export class PublishPendingError extends Error {
  constructor(public readonly hash: Hash | undefined, message: string) {
    super(message);
    this.name = 'PublishPendingError';
  }
}

/**
 * Refuses a configured liquidity the deployed factory would revert on: above its maxInitialLiquidity, or not above its
 * MIN_INITIAL_LIQUIDITY. Both limits are read from the factory by the route once per run. 0 (no liquidity) is always fine.
 */
export function checkLiquidityBounds(
  amount: bigint, bounds: { min: bigint; max: bigint }, name = 'X_INTENTS_INITIAL_LIQUIDITY_USDC',
): { ok: true } | { ok: false; error: string } {
  if (amount === 0n) return { ok: true };
  if (amount > bounds.max) return { ok: false, error: `${name} is above the factory maxInitialLiquidity (${bounds.max} units on chain)` };
  if (amount <= bounds.min) return { ok: false, error: `${name} is not above the factory MIN_INITIAL_LIQUIDITY (${bounds.min} units on chain)` };
  return { ok: true };
}

/** Timeout of each receipt wait in the route (approve and createMarkets). */
export const RECEIPT_TIMEOUT_MS = 25_000;
/** Reads, simulation, send, indexing and the response around the receipt waits. */
const UNIT_OVERHEAD_MS = 10_000;

/**
 * Time one unit needs: a receipt wait for createMarkets, plus one for approve when the allowance is short, plus
 * overhead. One wait is the original 35 s margin (review A).
 */
export function unitTimeNeededMs(needsApprove: boolean): number {
  return (needsApprove ? 2 : 1) * RECEIPT_TIMEOUT_MS + UNIT_OVERHEAD_MS;
}

/**
 * Start a unit only while the function's maxDuration still covers it, so a unit is never cut off between approve and
 * create. A unit that is not started stays approved for the next run.
 */
export function shouldStartUnit(startedAtMs: number, nowMs: number, maxDurationSeconds: number, needsApprove = false): boolean {
  return nowMs - startedAtMs + unitTimeNeededMs(needsApprove) <= maxDurationSeconds * 1000;
}

export type PublishDeps = {
  /** The deterministic market id of an intent. Default: the V2.1 id. */
  marketId?: (intentId: string) => Hash;
  /**
   * Builds the createMarket params. `now` is a fresh clock read right before sending; null means the market is already on
   * chain and is only being reconciled (no time or wording checks).
   */
  build: (intent: XIntent, now: Date | null) => BuildResult;
  /** The clock, read again right before a new transaction. */
  now: () => Date;
  /** Sends every market of the unit in one createMarkets transaction; the map is keyed by lowercase market id. */
  createMarkets: (markets: IntentMarket[]) => Promise<CreatedBatch>;
  indexMarket: (market: IntentMarket, created: { blockNumber: bigint; contractAddress: Address }) => Promise<void>;
  /** Marks every step of the unit published in one write; returns the rows changed. */
  markPublished: (entries: { intentId: string; marketId: string }[]) => Promise<number>;
  /** Marks every step of the unit failed in one write; returns the rows changed. */
  markFailed: (intentIds: string[], error: string) => Promise<number>;
  /** Factory marketById for each deterministic market id (lowercase id -> address, null when not created). */
  lookupMarkets: (marketIds: Hash[]) => Promise<Map<string, Address | null>>;
  /**
   * Readiness, funding and approve: run only when a new transaction is needed, after the on-chain check (audit 1.5), so a
   * market that already exists is reconciled whatever the balance, allowance or readiness. A reason skips the unit; its
   * rows stay approved.
   */
  beforeSend?: () => Promise<string | null>;
  /**
   * Reads a market's immutable identity and terms (read-only). Every market reconciled from a lookup (not from this run's
   * own receipt) is checked against what the intent would create before it is marked published; a difference fails the
   * unit for operator review and nothing is indexed. Without it, a reconciled market is published with a warning.
   */
  readMarketTerms?: (address: Address) => Promise<OnChainTerms>;
  /** The factory the markets must come from (compared with each market's factory()). */
  factory?: Address;
};

/** A V2.1 market's immutable identity and terms, as its public getters return them. */
export type OnChainTerms = {
  marketId: Hash; factory: Address; closeTime: bigint; termsHash: Hash; resolutionSourceHash: Hash; ancillaryDataHash: Hash;
  categoryId: number; oraclePolicyId: number;
  /** V3 only. */
  allowsEarlyClose?: boolean;
};

/**
 * Independent audit, phase 8: where a market found on chain by its deterministic id differs from the market this intent
 * would create. Empty: same identity (id, factory) and same terms (close, terms, source and ancillary commitments,
 * category, oracle policy). The policy version is not compared: it may move between runs without changing what settles.
 */
export function termsMismatches(expected: IntentMarket, actual: OnChainTerms, factory: Address | null): string[] {
  const out: string[] = [];
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (!same(actual.marketId, expected.marketId)) out.push('market id');
  if (factory && !same(actual.factory, factory)) out.push('factory');
  if (actual.closeTime !== expected.closeTime) out.push('close time');
  if (!same(actual.termsHash, expected.termsHash)) out.push('terms');
  if (!same(actual.resolutionSourceHash, expected.resolutionSourceHash)) out.push('resolution source');
  if (!same(actual.ancillaryDataHash, keccak256(expected.ancillaryData))) out.push('ancillary data');
  if (actual.categoryId !== expected.categoryId) out.push('category');
  if (actual.oraclePolicyId !== expected.oraclePolicyId) out.push('oracle policy');
  if (expected.allowsEarlyClose !== undefined && actual.allowsEarlyClose !== expected.allowsEarlyClose) out.push('early close');
  return out;
}

export type UnitResult = {
  /** unknown: the outcome could not be settled this run; skipped: not sent (beforeSend). The rows stay approved. */
  status: 'published' | 'failed' | 'unknown' | 'skipped';
  intentIds: string[];
  marketIds: string[];
  hash?: Hash;
  error?: string;
  warnings: string[];
};

const shortError = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 200);

/**
 * Publishes one unit, all or nothing. Order (audit 1.3): the factory is asked first, by the deterministic market ids, so
 * a market a previous run created is reconciled as published even after the outcome window has closed; an unreadable
 * factory leaves the rows approved for the next run. Only for a new transaction are the steps built, with the clock read
 * again right before sending; if any step cannot be built, or the batch fails, every step is marked failed and nothing
 * (or nothing more) is on chain. Index errors are warnings only.
 */
export async function publishUnit(unit: PublishUnit, deps: PublishDeps): Promise<UnitResult> {
  const intentIds = unit.intents.map((i) => i.id);
  const marketIds = unit.intents.map((i) => (deps.marketId ?? intentMarketId)(i.id));
  const warnings: string[] = [];
  const fail = async (error: string): Promise<UnitResult> => {
    await deps.markFailed(intentIds, error).catch((e) => { warnings.push(`not marked failed: ${shortError(e)}`); return 0; });
    return { status: 'failed', intentIds, marketIds: [], error, warnings };
  };
  const unknown = (error: string, hash?: Hash): UnitResult => ({ status: 'unknown', intentIds, marketIds: [], hash, error, warnings });
  const onChain = async (): Promise<{ all: Map<string, Address> | null; some: boolean } | null> => {
    const found = await deps.lookupMarkets(marketIds).catch(() => null);
    if (!found) return null;
    const present = new Map<string, Address>();
    for (const id of marketIds) {
      const address = found.get(id.toLowerCase());
      if (address && !/^0x0{40}$/i.test(address)) present.set(id.toLowerCase(), address);
    }
    return { all: present.size === marketIds.length ? present : null, some: present.size > 0 };
  };
  const partly = () => `${unit.ladderId ? 'ladder' : 'market'} partly on chain: operator check needed`;
  type Listed = IntentMarket | { intentId: string; marketId: Hash; legacyMarketId: string; error: string };
  /**
   * A unit found on chain by lookup (not from this run's receipt) is checked market by market before it is recorded.
   * Null: verified, or no reader (a warning). A result: the unit's outcome (failed for operator review, or unknown).
   */
  const verify = async (addresses: Map<string, Address>, list: Listed[]): Promise<UnitResult | null> => {
    if (!deps.readMarketTerms) { warnings.push('on-chain terms not verified: no reader configured'); return null; }
    const problems: string[] = [];
    for (const m of list) {
      if ('error' in m) { problems.push(`${m.legacyMarketId}: terms could not be rebuilt to compare (${m.error})`); continue; }
      const terms = await deps.readMarketTerms(addresses.get(m.marketId.toLowerCase())!).catch(() => null);
      if (!terms) return unknown('on chain, but its terms could not be read to verify: try again next run');
      const fields = termsMismatches(m, terms, deps.factory ?? null);
      if (fields.length) problems.push(`${m.legacyMarketId}: ${fields.join(', ')} differ`);
    }
    if (!problems.length) return null;
    const error = `on chain with different terms: operator review needed (${problems.join('; ')})`.slice(0, 300);
    console.error(`X Intents: ${error} (${intentIds.join(', ')})`);
    return fail(error);
  };

  // Review A and audit 1.3: a market may already exist from a run that was cut off after sending. Never send twice, and
  // never fail a landed market for a check (such as the 24-hour minimum) that only applies to new markets.
  const before = await onChain();
  if (!before) return unknown('could not read the factory: try again next run');
  if (before.all) {
    const list = reconciled();
    return (await verify(before.all, list)) ?? finish(before.all, 0n, undefined, list);
  }
  if (before.some) { console.error(`X Intents: ${partly()} (${intentIds.join(', ')})`); return fail(partly()); }
  if (unit.incomplete) return fail(unit.incomplete.slice(0, 200));
  const skip = deps.beforeSend ? await deps.beforeSend() : null;
  if (skip) return { status: 'skipped', intentIds, marketIds: [], error: skip, warnings };

  const now = deps.now();
  const markets: IntentMarket[] = [];
  for (const intent of unit.intents) {
    const built = deps.build(intent, now);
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
    // The transaction may have landed anyway: ask the factory before recording anything.
    const after = await onChain();
    if (after?.all) return (await verify(after.all, markets)) ?? finish(after.all, 0n, undefined, markets);
    if (error instanceof PublishPendingError || !after) {
      return unknown(`outcome unknown: ${shortError(error)}`.slice(0, 200), error instanceof PublishPendingError ? error.hash : undefined);
    }
    if (after.some) return fail(partly());
    return fail(`createMarkets failed: ${shortError(error)}`.slice(0, 200));
  }
  const fromReceipt = new Map<string, Address>();
  for (const m of markets) {
    const address = batch.addresses.get(m.marketId.toLowerCase());
    if (address) fromReceipt.set(m.marketId.toLowerCase(), address);
  }
  if (fromReceipt.size === markets.length) return finish(fromReceipt, batch.blockNumber, batch.hash, markets);
  const after = await onChain();
  if (after?.all) return (await verify(after.all, markets)) ?? finish(after.all, batch.blockNumber, batch.hash, markets);
  // The transaction succeeded; if the factory cannot be read now, the next run's existence check settles it.
  if (!after) return unknown('created, but the factory could not be read to confirm: try again next run', batch.hash);
  return fail(`market created event missing for ${markets.filter((m) => !fromReceipt.has(m.marketId.toLowerCase())).map((m) => m.legacyMarketId).join(', ')}`.slice(0, 200));

  /** The params of markets already on chain, for the index: built without the checks for new markets. */
  function reconciled(): (IntentMarket | { intentId: string; marketId: Hash; legacyMarketId: string; error: string })[] {
    return unit.intents.map((intent, n) => {
      const built = deps.build(intent, null);
      return built.ok ? built.market : { intentId: intent.id, marketId: marketIds[n], legacyMarketId: `${X_INTENT_MARKET_PREFIX}-${intent.id}`, error: built.error };
    });
  }

  async function finish(addresses: Map<string, Address>, blockNumber: bigint, hash: Hash | undefined, list: Listed[]): Promise<UnitResult> {
    for (const market of list) {
      if ('error' in market) warnings.push(`[${market.legacyMarketId}] on chain but not indexed: ${market.error}`.slice(0, 200));
      else {
        const contractAddress = addresses.get(market.marketId.toLowerCase())!;
        await deps.indexMarket(market, { blockNumber, contractAddress })
          .catch((error) => warnings.push(`[${market.legacyMarketId}] index update failed: ${shortError(error)}`));
      }
    }
    // One write for every step (audit 1.2): a ladder is never left part published, part approved. If the write fails the
    // rows stay approved and the next run's on-chain check marks them published without a second transaction.
    const marked = await deps.markPublished(list.map((m) => ({ intentId: m.intentId, marketId: m.marketId }))).catch((error) => {
      warnings.push(`on chain but not marked published: ${shortError(error)}`.slice(0, 200));
      return list.length;
    });
    if (marked < list.length) warnings.push(`on chain, but ${list.length - marked} of ${list.length} rows were no longer approved`);
    return { status: 'published', intentIds, marketIds: list.map((m) => m.marketId), hash, warnings };
  }
}
