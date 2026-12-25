/**
 * Pure maths for the V2.1 Portfolio: holdings from outcome-token transfers, the settlement stage, claim eligibility,
 * AMM value and router cost basis. No I/O, so it is unit tested. The wallet's money never depends on this file:
 * claims are simulated and sent from the browser, and the contracts refuse anything the wallet does not hold.
 */

import type { MarketFacts } from './market-facts';

const ADDRESS = /^0x[a-fA-F0-9]{40}$/;
export const isPortfolioAddress = (value: string): boolean => ADDRESS.test(value);

const lower = (value: unknown) => String(value ?? '').toLowerCase();

function toBig(value: unknown): bigint | null {
  if (typeof value === 'bigint') return value >= 0n ? value : null;
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  return null;
}

export type TokenTransfer = { token: string; from: string; to: string; amount: string | bigint };

/** Net outcome-token balance per token address (lowercase): transfers in minus transfers out. Zero balances are dropped. */
export function netHoldings(wallet: string, transfers: TokenTransfer[]): Map<string, bigint> {
  const me = lower(wallet);
  const balances = new Map<string, bigint>();
  for (const transfer of transfers) {
    const amount = toBig(transfer.amount);
    if (amount === null || amount === 0n) continue;
    const from = lower(transfer.from);
    const to = lower(transfer.to);
    if (from === to) continue;
    const token = lower(transfer.token);
    if (to === me) balances.set(token, (balances.get(token) ?? 0n) + amount);
    if (from === me) balances.set(token, (balances.get(token) ?? 0n) - amount);
  }
  for (const [token, balance] of [...balances]) if (balance <= 0n) balances.delete(token);
  return balances;
}

export type Stage =
  | { stage: 'trading' }
  | { stage: 'closed' }
  | { stage: 'proposed'; disputeDeadline: number | null }
  | { stage: 'resolved'; outcome?: string | null }
  | { stage: 'voided' };

export type StageInput = {
  marketState: string;
  oracleState: string;
  outcome: string | null;
  closeTime: number;
  tradingCutoff: number;
  closedEarlyAt: number | null;
  nowSec: number;
  /** proposedAt + liveness from the settlement oracle, when the market is in the proposed state. */
  disputeDeadline: number | null;
};

export function settlementStage(input: StageInput): Stage {
  if (input.marketState === 'VOIDED') return { stage: 'voided' };
  if (input.marketState === 'RESOLVED') return { stage: 'resolved', outcome: input.outcome };
  if (input.oracleState === 'PROPOSED' || input.oracleState === 'DISPUTED') {
    return { stage: 'proposed', disputeDeadline: input.oracleState === 'PROPOSED' ? input.disputeDeadline : null };
  }
  const cutoffAt = input.closeTime - input.tradingCutoff;
  if (input.marketState === 'CLOSED' || input.closedEarlyAt || input.nowSec >= cutoffAt) return { stage: 'closed' };
  return { stage: 'trading' };
}

export type Claim =
  | { kind: 'winning'; amount: bigint; payout: bigint }
  | { kind: 'voided'; yes: bigint; no: bigint; payout: bigint };

/**
 * What the wallet can redeem right now, or null. Winning: only the winning side's tokens (redeemWinning pays 1:1).
 * Voided: both sides together, half a unit each (redeemVoided pays (yes + no) / 2, so a total of 1 pays nothing).
 */
export function claimFor(stage: Stage, yes: bigint, no: bigint): Claim | null {
  if (stage.stage === 'resolved') {
    if (stage.outcome !== 'YES' && stage.outcome !== 'NO') return null;
    const amount = stage.outcome === 'YES' ? yes : no;
    return amount > 0n ? { kind: 'winning', amount, payout: amount } : null;
  }
  if (stage.stage === 'voided') {
    const payout = (yes + no) / 2n;
    return payout > 0n ? { kind: 'voided', yes, no, payout } : null;
  }
  return null;
}

export function summarizeClaims(rows: { marketId: string; claim: Claim | null }[]) {
  const claimable = rows.filter((row) => row.claim !== null);
  return {
    markets: claimable.map((row) => row.marketId),
    payout: claimable.reduce((sum, row) => sum + (row.claim?.payout ?? 0n), 0n),
  };
}

const MICRO = 1_000_000n;

/** YES price in millionths of a unit. The scarcer token is the pricier one: P(YES) = noReserve / total. */
export function yesPriceMicro(yesReserve: bigint, noReserve: bigint): bigint | null {
  const total = yesReserve + noReserve;
  if (yesReserve <= 0n || noReserve <= 0n || total <= 0n) return null;
  return (noReserve * MICRO) / total;
}

/** Value of `tokens` in raw USDC units. Null when there is no honest figure (no price, or a voided market). */
export function positionValueRaw(
  side: 'YES' | 'NO',
  tokens: bigint,
  yesPrice: bigint | null,
  stage?: Stage,
): bigint | null {
  if (stage?.stage === 'voided') return null;
  if (stage?.stage === 'resolved' && (stage.outcome === 'YES' || stage.outcome === 'NO')) {
    return stage.outcome === side ? tokens : 0n;
  }
  if (yesPrice === null) return null;
  const price = side === 'YES' ? yesPrice : MICRO - yesPrice;
  return (tokens * price) / MICRO;
}

export type CostSide = { spent: bigint; proceeds: bigint; net: bigint } | null;
type EventRow = { eventName: string; payload: unknown };

/**
 * Cost per side from router Bought and Sold events for one market. Spend counts buys whose tokens went to the wallet;
 * proceeds count sales by the wallet. A side with no recorded buy is null (tokens may have arrived by transfer).
 */
export function costBasis(wallet: string, marketAddress: string, events: EventRow[]): { YES: CostSide; NO: CostSide } {
  const me = lower(wallet);
  const market = lower(marketAddress);
  const acc = {
    YES: { spent: 0n, proceeds: 0n, bought: false },
    NO: { spent: 0n, proceeds: 0n, bought: false },
  };
  for (const event of events) {
    const p = event.payload as Record<string, unknown> | null;
    if (!p || typeof p !== 'object' || lower(p.market) !== market) continue;
    const side = p.yes === true ? 'YES' : p.yes === false ? 'NO' : null;
    if (!side) continue;
    if (event.eventName === 'Bought' && lower(p.recipient) === me) {
      const usdcIn = toBig(p.usdcIn);
      if (usdcIn === null) continue;
      acc[side].spent += usdcIn;
      acc[side].bought = true;
    } else if (event.eventName === 'Sold' && lower(p.seller) === me) {
      const usdcOut = toBig(p.usdcOut);
      if (usdcOut === null) continue;
      acc[side].proceeds += usdcOut;
    }
  }
  const out = (side: 'YES' | 'NO'): CostSide => acc[side].bought
    ? { spent: acc[side].spent, proceeds: acc[side].proceeds, net: acc[side].spent - acc[side].proceeds }
    : null;
  return { YES: out('YES'), NO: out('NO') };
}

export type PortfolioMarket = {
  marketId: string;
  marketAddress: string;
  question: string | null;
  marketState: string;
  oracleState: string;
  outcome: string | null;
  closeTime: number;
  tradingCutoff: number;
  closedEarlyAt: number | null;
};

export type SidePosition = {
  tokensRaw: string;
  /** Value in raw USDC units at the AMM price (or the settled value); null when there is no honest figure. */
  valueRaw: string | null;
  /** Net money put in (buys minus sales) in raw USDC units; null when no router buy is recorded for this side. */
  costRaw: string | null;
  /** value minus cost, raw USDC units; null when either is unknown. */
  pnlRaw: string | null;
  /** V2.1: average price paid per share in millionths; null when unknown. */
  avgPriceMicro?: string | null;
};

export type PortfolioPosition = {
  marketId: string;
  marketAddress: string;
  question: string | null;
  stage: Stage['stage'];
  outcome: string | null;
  disputeDeadline: number | null;
  closeTime: number;
  yesPriceMicro: string | null;
  yes: SidePosition | null;
  no: SidePosition | null;
  /** The redeem the wallet can send right now; null when there is nothing to claim. */
  claim: { kind: Claim['kind']; payoutRaw: string; yesRaw: string; noRaw: string; amountRaw: string } | null;
  /** V2.1: the market as the Markets page shows it. */
  facts?: MarketFacts;
};

/** One market's row, or null when the wallet holds neither token. */
export function buildPosition(input: {
  wallet: string;
  market: PortfolioMarket;
  yes: bigint;
  no: bigint;
  reserves: { yes: bigint; no: bigint } | null;
  disputeDeadline: number | null;
  /** Null when some trades could not be read: cost and profit are then unknown, not understated. */
  events: EventRow[] | null;
  /** V3: a cancelled market's tokens count at the half USDC each one pays. V2.1 rows leave their value and profit out. */
  valueVoided?: boolean;
  nowSec: number;
}): PortfolioPosition | null {
  const { market, yes, no } = input;
  if (yes <= 0n && no <= 0n) return null;
  const stage = settlementStage({
    marketState: market.marketState,
    oracleState: market.oracleState,
    outcome: market.outcome,
    closeTime: market.closeTime,
    tradingCutoff: market.tradingCutoff,
    closedEarlyAt: market.closedEarlyAt,
    nowSec: input.nowSec,
    disputeDeadline: input.disputeDeadline,
  });
  const price = input.reserves ? yesPriceMicro(input.reserves.yes, input.reserves.no) : null;
  const basis = input.events ? costBasis(input.wallet, market.marketAddress, input.events) : { YES: null, NO: null };
  const side = (name: 'YES' | 'NO', tokens: bigint): SidePosition | null => {
    if (tokens <= 0n) return null;
    const value = input.valueVoided && stage.stage === 'voided' ? tokens / 2n : positionValueRaw(name, tokens, price, stage);
    const cost = basis[name];
    return {
      tokensRaw: tokens.toString(),
      valueRaw: value === null ? null : value.toString(),
      costRaw: cost ? cost.net.toString() : null,
      pnlRaw: value !== null && cost ? (value - cost.net).toString() : null,
    };
  };
  const claim = claimFor(stage, yes, no);
  return {
    marketId: market.marketId,
    marketAddress: market.marketAddress,
    question: market.question,
    stage: stage.stage,
    outcome: market.outcome,
    disputeDeadline: stage.stage === 'proposed' ? stage.disputeDeadline : null,
    closeTime: market.closeTime,
    yesPriceMicro: price === null ? null : price.toString(),
    yes: side('YES', yes),
    no: side('NO', no),
    claim: claim
      ? {
          kind: claim.kind,
          payoutRaw: claim.payout.toString(),
          yesRaw: (claim.kind === 'voided' ? claim.yes : 0n).toString(),
          noRaw: (claim.kind === 'voided' ? claim.no : 0n).toString(),
          amountRaw: (claim.kind === 'winning' ? claim.amount : 0n).toString(),
        }
      : null,
  };
}
