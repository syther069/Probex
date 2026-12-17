/**
 * X Intents manual settlement (docs/superpowers/specs/2026-12-08-public-launch-fixes-design.md, "event markets, close
 * early and propose"): event and word_watch markets settle by hand. The operator closes trading early when the named
 * source has reported, requests resolution, then proposes YES, NO or void. Pure logic only: gate, market phase,
 * eligibility of each action, request parsing. The route does the chain reads and sends nothing without these checks.
 *
 * Contract facts (src/contracts/v2_1): closeEarly is factory-only (factory.batchCloseEarly); requestResolution needs a
 * closed market; proposeOutcome is proposer-only and moves NO funds from the proposer (the bond is posted by a
 * disputer, the reward comes from the market). The balance check below is therefore a gas check; the on-chain
 * proposerBond is read and reported, never assumed.
 */
import { publishNetworkGuard } from '@/lib/x-intents-publish';
import { ORACLE_NO_PRICE, ORACLE_UNDETERMINED_PRICE, ORACLE_YES_PRICE } from '@/lib/settlement-oracle-abi';
import type { ArcNetworkId } from '@/lib/arc-network';
import type { IntentKind } from '@/lib/x-intents-types';
import { parseEventLogs, type Log } from 'viem';
import { ARCSIGNAL_FACTORY_V2_1_ABI } from '@/lib/contracts-v2_1';

/** Arc pays gas in USDC: the operator must keep this much (0.05 USDC, 6 decimals) to send a transaction. */
export const SETTLE_GAS_RESERVE_UNITS = 50_000n;
/** ARBITRATION_WINDOW in ArcSignalSettlementOracleV2_1: a proposal must leave liveness plus this before voidAfter. */
export const ARBITRATION_WINDOW_SECONDS = 172_800n;

export type SettleAction = 'close' | 'request' | 'propose';
export type ProposeChoice = 'YES' | 'NO' | 'VOID';
export const CHOICE_PRICE: Record<ProposeChoice, bigint> = {
  YES: ORACLE_YES_PRICE, NO: ORACLE_NO_PRICE, VOID: ORACLE_UNDETERMINED_PRICE,
};

const MANUAL_KINDS: readonly IntentKind[] = ['event', 'word_watch'];
export const isManualKind = (kind: IntentKind): boolean => MANUAL_KINDS.includes(kind);

export type Gate = { ok: true } | { ok: false; status: number; reason: string };

/** Flag first, then the same network guard as publishing (testnet only, RPC chain id checked, mainnet refused). */
export function settleGate(input: {
  enabled: string | undefined;
  networkId: ArcNetworkId;
  chainId: number;
  rpcChainId: number | null;
  allowNetworks: string | undefined;
}): Gate {
  if (input.enabled !== 'true') return { ok: false, status: 403, reason: 'ENABLE_X_INTENTS_SETTLE is not true' };
  const guard = publishNetworkGuard({
    networkId: input.networkId, chainId: input.chainId, rpcChainId: input.rpcChainId, allowNetworks: input.allowNetworks,
  });
  return guard.ok ? { ok: true } : { ok: false, status: 403, reason: guard.reason };
}

/** Price intents settle automatically; only event and word_watch are settled here. */
export function settleKindGate(kind: IntentKind): Gate {
  return isManualKind(kind) ? { ok: true }
    : { ok: false, status: 400, reason: 'Price intents settle automatically; only event and word_watch markets are settled here' };
}

// ---------------------------------------------------------------------------------------------------------------
// Market state

/** Values read from the market (and its oracle request) on chain. Seconds and units are bigint like on chain. */
export type MarketSnapshot = {
  nowSec: bigint;
  /** MarketState: 0 OPEN, 1 CLOSED, 2 RESOLVED, 3 VOIDED (marketState() already reflects closeTime). */
  marketState: number;
  closeTime: bigint;
  tradingCutoff: bigint;
  closedEarlyAt: bigint;
  /** OracleState: 0 NONE, 1 REQUESTED, 2 PROPOSED, 3 DISPUTED, 4 SETTLED. */
  oracleState: number;
  /** BinaryOutcome: 0 UNSET, 1 YES, 2 NO, 3 UNDETERMINED. */
  outcome: number;
  voidAfter: bigint;
  liveness: bigint;
  proposerBond: bigint;
  requestKey: `0x${string}`;
  /** getRequest(requestKey).state on the oracle, null when there is no request. */
  requestState: number | null;
  /** getRequest(requestKey).liveness, null when there is no request. */
  requestLiveness: bigint | null;
};

export type MarketPhase =
  | 'open' | 'closed' | 'closed_early' | 'resolution_requested' | 'proposed' | 'disputed' | 'settled' | 'voided';

export const PHASE_LABEL: Record<MarketPhase, string> = {
  open: 'Open', closed: 'Closed', closed_early: 'Closed early', resolution_requested: 'Resolution requested',
  proposed: 'Proposed', disputed: 'Disputed', settled: 'Settled', voided: 'Voided',
};

const ZERO_KEY = /^0x0{64}$/;
const hasRequest = (s: MarketSnapshot) => !ZERO_KEY.test(s.requestKey) && s.requestState !== null && s.requestState !== 0;

export function marketPhase(s: MarketSnapshot): MarketPhase {
  if (s.marketState === 3) return 'voided';
  if (s.marketState === 2 || s.oracleState === 4) return 'settled';
  if (s.oracleState === 3) return 'disputed';
  if (s.oracleState === 2) return 'proposed';
  if (s.oracleState === 1) return 'resolution_requested';
  if (s.marketState === 0) return 'open';
  return s.closedEarlyAt > 0n ? 'closed_early' : 'closed';
}

export type Refusal = { ok: false; reason: string };
const refuse = (reason: string): Refusal => ({ ok: false, reason });

/** Trading closes early only while the market is OPEN. */
export function closeEligibility(s: MarketSnapshot): { ok: true } | Refusal {
  const phase = marketPhase(s);
  if (phase === 'open') return { ok: true };
  return refuse(`Only an open market can be closed early; this one is: ${PHASE_LABEL[phase].toLowerCase()}`);
}

/** Resolution is requested once, after close, and only while the proposal window can still fit. */
export function requestEligibility(s: MarketSnapshot): { ok: true } | Refusal {
  if (s.marketState === 0) return refuse('The market is still open: close trading first');
  if (s.marketState !== 1) return refuse('The market is already resolved or voided');
  if (s.oracleState !== 0) return refuse('Resolution was already requested');
  if (s.nowSec + s.liveness > s.voidAfter) return refuse('Too late to request resolution: the market is about to void');
  return { ok: true };
}

/** The last second a proposal is accepted: voidAfter - liveness - 48 h (TooLateToPropose in the oracle). */
export const proposalDeadline = (voidAfter: bigint, requestLiveness: bigint): bigint =>
  voidAfter - requestLiveness - ARBITRATION_WINDOW_SECONDS;

export type ProposeCheck =
  | { ok: true; price: bigint; deadline: bigint; bond: bigint; bondCovered: boolean }
  | Refusal;

/**
 * Everything checked before a proposal is simulated. `balance` is the signer's USDC (6 decimals). Only the gas reserve
 * blocks; the on-chain `proposerBond` is reported, and `bondCovered` says whether the balance would cover it too.
 */
export function proposeEligibility(input: {
  snapshot: MarketSnapshot; choice: ProposeChoice; signer: string; proposer: string | null; balance: bigint;
}): ProposeCheck {
  const s = input.snapshot;
  if (s.marketState === 0) return refuse('The market is still open: close trading first');
  if (s.marketState !== 1) return refuse('The market is already resolved or voided');
  if (!hasRequest(s) || s.oracleState === 0) return refuse('Resolution is not requested yet: use "Request resolution" first');
  if (s.requestState !== 1) return refuse('The request is not waiting for a proposal (already proposed, disputed or settled)');
  if (input.proposer === null) return refuse('The market oracle is not a settlement oracle');
  if (input.proposer.toLowerCase() !== input.signer.toLowerCase()) return refuse('The configured key is not the oracle proposer');
  const deadline = proposalDeadline(s.voidAfter, s.requestLiveness ?? s.liveness);
  if (s.nowSec > deadline) return refuse(`The proposal window closed at ${new Date(Number(deadline) * 1000).toISOString()}: the market will void`);
  if (input.balance < SETTLE_GAS_RESERVE_UNITS) return refuse('Operator USDC is below the 0.05 USDC gas reserve');
  return {
    ok: true, price: CHOICE_PRICE[input.choice], deadline, bond: s.proposerBond,
    bondCovered: input.balance >= s.proposerBond + SETTLE_GAS_RESERVE_UNITS,
  };
}

/** Which actions the page may offer for this state (the route re-checks each one). */
export function availableActions(s: MarketSnapshot): SettleAction[] {
  const out: SettleAction[] = [];
  if (closeEligibility(s).ok) out.push('close');
  if (requestEligibility(s).ok) out.push('request');
  if (s.marketState === 1 && s.requestState === 1) out.push('propose');
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Request body

export type SettleBody = { action: SettleAction; result: ProposeChoice | null; confirm: string };

export function parseSettleBody(body: unknown): { ok: true; value: SettleBody } | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Body must be a JSON object' };
  const { action, result, confirm } = body as { action?: unknown; result?: unknown; confirm?: unknown };
  if (action !== 'close' && action !== 'request' && action !== 'propose') return { ok: false, error: 'action must be "close", "request" or "propose"' };
  if (typeof confirm !== 'string' || !confirm.trim()) return { ok: false, error: 'confirm is required: type the market address' };
  if (action !== 'propose') return { ok: true, value: { action, result: null, confirm: confirm.trim() } };
  if (result !== 'YES' && result !== 'NO' && result !== 'VOID') return { ok: false, error: 'result must be "YES", "NO" or "VOID"' };
  return { ok: true, value: { action, result, confirm: confirm.trim() } };
}

/** The typed confirmation must be the market address, taken from the chain, not from the client. */
export const confirmationMatches = (confirm: string, marketAddress: string): boolean =>
  confirm.trim().toLowerCase() === marketAddress.toLowerCase();

/**
 * Gas limit for a settle transaction: the estimate plus 50%. factory._runBatch catches each market's failure, so
 * estimateGas finds the lowest limit at which the OUTER call succeeds, and at that limit the inner call can run out of
 * gas without reverting anything (seen on Arc testnet 2026-12-17: two "successful" requests that changed nothing).
 */
export const withGasMargin = (estimate: bigint): bigint => (estimate * 3n) / 2n;

/**
 * The factory's verdict for one market in a batch transaction. A receipt with status success is not enough: the
 * factory logs BatchResolutionAction(market, selector, success, result) and carries on when the market call fails.
 */
export function batchActionResult(logs: readonly Log[], factory: string, market: string): { ok: true } | { ok: false; reason: string } {
  const events = parseEventLogs({ abi: ARCSIGNAL_FACTORY_V2_1_ABI, eventName: 'BatchResolutionAction', logs: logs as Log[], strict: false })
    .filter((e) => e.address.toLowerCase() === factory.toLowerCase() && String(e.args.market ?? '').toLowerCase() === market.toLowerCase());
  if (events.length === 0) return { ok: false, reason: 'The factory logged no result for this market' };
  if (events.some((e) => e.args.success !== true)) return { ok: false, reason: 'The market call failed inside the factory batch; nothing changed on chain' };
  return { ok: true };
}
