/**
 * What may be created on Arc mainnet at launch, and how much of it (mainnet plan 6.1, PR 12). Pure. These numbers are
 * code, not settings, so raising one is a reviewed change. The owner approved the caps on 2026-12-23, the limits per
 * approval and per day after that, and a seed from 10 USDC (it was 25) on 2026-12-27.
 */
import { v2_1Timing, V2_1_EVENT_LIVENESS_SECONDS, V2_1_PROPOSAL_WINDOW_SECONDS } from '@/lib/contracts-v2_1';
import { getNetwork } from '@/lib/networks';
import { intentCloseTime, intentInitialLiquidity, type PublishTarget } from '@/lib/x-intents-publish';
import { sourceAllowed } from '@/lib/x-intents-rules';
import { settlementReview } from '@/lib/x-intents-settlement-review';
import type { XIntent } from '@/lib/x-intents-types';

const USDC = 1_000_000n;

export const MAINNET_LIMITS = {
  minSeed: 10n * USDC,
  maxSeed: 100n * USDC,
  /** The factory's live caps may be lower than these, never higher. */
  marketCap: 1_000n * USDC,
  protocolCap: 10_000n * USDC,
  /**
   * One approval is one transaction: a single market, or a ladder of 2 steps. The owner approved 3, but Arc refuses any
   * transaction above txGas, and one market takes 6.3M to 8.8M gas depending on the length of its terms.
   */
  marketsPerAction: 2,
  txGas: 16_777_216n,
  /** Kept free per market for adding the seed, about 0.33M gas. */
  seedGas: 400_000n,
  /** Rolling 24 hours. */
  marketsPerDay: 5,
  seedPerDay: 300n * USDC,
  /** Creating a market costs about 6.3M gas: about 0.13 USDC at Arc's 20 gwei floor. This leaves room for a 4x price. */
  gasPerMarket: USDC / 2n,
} as const;

export const MAINNET_CREATION_FLAG = 'ENABLE_MAINNET_MARKET_CREATION';
export const MAINNET_SEED_SETTING = 'X_INTENTS_INITIAL_LIQUIDITY_USDC_MAINNET';
export const MAINNET_CONSOLE_ONLY = 'Mainnet markets are created only from the owner console, from approved X Intents';

/**
 * How long after close the result of a V3 price market can still be proposed. V2.1 has 6 h, which is too short here: the
 * first Chainlink price after close can take a day, and an unclear price then waits for the owner.
 */
const V3_PRICE_PROPOSAL_WINDOW_SECONDS = 172_800n;

/**
 * How long anyone can dispute a proposed result, for price and event markets alike. Nobody is alerted when a result is
 * proposed, so the owner needs a whole day to see it. ORACLE_MIN_LIVENESS in .env.mainnet.example is the same number.
 */
export const V3_DISPUTE_SECONDS = V2_1_EVENT_LIVENESS_SECONDS;

/**
 * Cutoffs, event timing and the arbitration window are V2.1's. A price market is cancelled 5 days and 2 hours after close
 * without a result: 48 h to propose, 24 h to dispute, 48 h for the arbiter and 2 h of grace.
 */
export const V3_TARGET: PublishTarget = {
  generation: 'v3',
  timing: (closeTime, kind, options) => {
    const liveness = options?.liveness ?? V3_DISPUTE_SECONDS;
    const t = v2_1Timing({ closeTime, liveness, kind });
    const extra = kind === 'crypto' ? V3_PRICE_PROPOSAL_WINDOW_SECONDS - V2_1_PROPOSAL_WINDOW_SECONDS.crypto : 0n;
    return { liveness, voidAfter: t.voidAfter + extra, extraParams: { tradingCutoff: t.tradingCutoff } };
  },
};

/** The seed per market: none when unset or 0 (the owner adds it later on the market page), else inside the approved range. */
export function mainnetSeed(env: NodeJS.ProcessEnv = process.env): { ok: true; amount: bigint } | { ok: false; error: string } {
  const seed = intentInitialLiquidity(env, MAINNET_SEED_SETTING);
  if (!seed.ok) return seed;
  const problem = seedProblem(seed.amount);
  return problem ? { ok: false, error: `${MAINNET_SEED_SETTING} ${problem}` } : seed;
}

/** Why this is not a seed the launch allows, or null. */
export function seedProblem(amount: bigint): string | null {
  const { minSeed, maxSeed } = MAINNET_LIMITS;
  return amount === 0n || (amount >= minSeed && amount <= maxSeed) ? null : `must be 0 for no seed, or from ${minSeed / USDC} to ${maxSeed / USDC} USDC`;
}

/**
 * Why this intent may not become a mainnet market; empty when it may. Price: an asset with a Chainlink feed on Arc.
 * Event: the source check positively confirmed an official, scheduled publication of this exact result, and trading
 * stops at that release. A missing check is a problem here (settlementReview alone says nothing about one), and
 * X_INTENTS_EXTRA_SOURCE_HOSTS does not count. Any settlement conflict or warning refuses too (M5).
 * `ownerCheckedSource`: a listing the owner wrote, who opened the source and confirmed those facts with the passkey. It
 * takes the place of the source check only; every other rule stays.
 */
export function launchProblems(intent: XIntent, { ownerCheckedSource = false }: { ownerCheckedSource?: boolean } = {}): string[] {
  const out: string[] = [];
  if (intent.kind === 'word_watch') out.push('word-watch markets are not offered on mainnet at launch');
  else if (intent.kind === 'price') {
    const feeds = Object.keys(getNetwork('mainnet').chainlinkFeeds);
    if (!feeds.includes(String(intent.symbol ?? '').toUpperCase())) out.push(`price markets are only offered on ${feeds.join(', ')}`);
  } else {
    if (!sourceAllowed(intent.sourceUrl, {})) out.push('the source is not on the official-source list');
    const step = intent.evidence?.shadow?.sourceCheck;
    const evidence = step?.status === 'done' && step.value.verdict === 'confirmed' ? step.value.evidence : undefined;
    if (!ownerCheckedSource) {
      if (!evidence?.exactOutcome || !evidence.officialSource) out.push('no source check has confirmed that the official source publishes this exact result');
      else if (!evidence.scheduled || !evidence.upcomingSchedule) out.push('the source has no confirmed publication schedule');
    }
    const close = intentCloseTime(intent);
    if (!intent.deadlineTime || close === null || close * 1000 !== Date.parse(intent.deadlineTime)) out.push('trading must close at the scheduled publication time');
  }
  const review = settlementReview(intent);
  return [...out, ...review.blocking, ...review.warnings];
}

/** Markets the console started creating in the last 24 hours, from the payloads the owner signed: market id to seed. */
export function marketsStarted(payloads: Record<string, unknown>[]): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const p of payloads) {
    for (const m of Array.isArray(p.markets) ? p.markets as { marketId: string }[] : []) {
      const [id, seed] = [String(m.marketId).toLowerCase(), BigInt(String(p.seedUnits))];
      // Tried twice with another seed: only one of them can have been spent, so the larger one counts.
      if (seed >= (out.get(id) ?? 0n)) out.set(id, seed);
    }
  }
  return out;
}

/** The daily limits. Markets already counted (this action itself, or a second try) are not counted twice. */
export function dailyLimitProblem(started: Map<string, bigint>, marketIds: string[], seed: bigint): string | null {
  const own = new Set(marketIds.map((id) => id.toLowerCase()));
  const others = [...started].filter(([id]) => !own.has(id));
  if (others.length + own.size > MAINNET_LIMITS.marketsPerDay) {
    return `Daily limit: ${others.length} of ${MAINNET_LIMITS.marketsPerDay} mainnet markets were started in the last 24 hours`;
  }
  const used = others.reduce((sum, [, amount]) => sum + amount, 0n);
  if (used + seed * BigInt(own.size) > MAINNET_LIMITS.seedPerDay) {
    return `Daily limit: ${used / USDC} of ${MAINNET_LIMITS.seedPerDay / USDC} USDC seed liquidity was used in the last 24 hours`;
  }
  return null;
}
