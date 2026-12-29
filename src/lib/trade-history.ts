/**
 * One wallet's story in one market, worked out from its trades on chain and not from what it still holds: what it bought,
 * paid and got back, how the market ended, and every transaction. Pure, so it is unit tested. The Portfolio's History and
 * any page that shows a wallet's record use it (wallet-portfolio.ts reads the data).
 *
 * Money is unknown (null), never zero, when the trades do not explain the tokens the wallet holds: a transfer from another
 * wallet, a deposit into a pool, or a trade that has not been read yet.
 */
import { claimFor, netHoldings, positionValueRaw, type Stage } from './v2_1-portfolio';

export type WalletEvent = { eventName: string; payload: unknown; hash: string; logIndex: number; block: number };
export type WalletTransfer = { token: string; from: string; to: string; amount: string | bigint; hash: string; logIndex: number; block: number };

export type Token = 'YES' | 'NO';
/** `payout`: the exchange on mainnet sent it by itself. */
export type TradeKind = 'buy' | 'sell' | 'merge' | 'claim' | 'refund' | 'received' | 'sent' | 'payout';
export type TradeLine = {
  kind: TradeKind; side: Token | 'BOTH'; tokensRaw: string;
  /** USDC paid (buy) or received. Null when tokens moved without a trade. */
  usdcRaw: string | null;
  /** Mainnet: the fee of this match, not part of `usdcRaw`. */
  feeRaw?: string;
  hash: string; block: number;
  /** Unix seconds, or null when the block's time could not be read. */
  at: number | null;
};

/**
 * open, waiting (closed, no result yet), won (ready to claim), claimed, lost, refund (cancelled, refund ready), refunded,
 * sold (no tokens left before the market paid out).
 */
export type HistoryStatus = 'open' | 'waiting' | 'won' | 'claimed' | 'lost' | 'refund' | 'refunded' | 'sold';

export type HistorySide = { token: Token; boughtRaw: string; heldRaw: string; paidRaw: string | null; avgPriceMicro: string | null };

export type HistoryEntry = {
  marketId: string;
  marketAddress: string;
  side: Token | 'BOTH';
  status: HistoryStatus;
  /** The market's actual result; null while there is none. */
  result: Token | 'CANCELLED' | null;
  sides: HistorySide[];
  paidRaw: string | null;
  receivedRaw: string | null;
  /** What the tokens still held are worth: at the market price, or what a claim pays. */
  valueRaw: string | null;
  /** Received plus value minus paid. */
  pnlRaw: string | null;
  /** Whether the profit or loss can still change. */
  final: boolean;
  /** False when the trades do not explain the tokens, so the amounts above are unknown. */
  known: boolean;
  firstAt: number | null;
  lastAt: number | null;
  lastBlock: number | null;
  /** Oldest first. */
  trades: TradeLine[];
  /** Mainnet: all fees, not part of `paidRaw` or `receivedRaw`. */
  feesRaw?: string | null;
  /** How many older transactions are left out of `trades`. */
  older?: number;
  /** Mainnet: its own label and sentence, because nothing is claimed there. */
  words?: { label: string; text: string | null };
};

export type HistoryInput = {
  wallet: string;
  market: { marketId: string; marketAddress: string; yesToken: string; noToken: string };
  stage: Stage;
  /** Price of YES in millionths, from the pool; null without one. */
  yesPrice: bigint | null;
  /** The tokens the wallet holds on chain now, or null when the chain could not be read. */
  held: { yes: bigint; no: bigint } | null;
  /** May hold rows of other wallets and markets, and the same row twice. */
  events: WalletEvent[];
  transfers: WalletTransfer[];
  timeOf: (block: number) => number | null;
};

/** 0.01 token pays at most one cent. A sale can leave a few millionths behind: that is not a position and not a claim. */
export const DUST = 10_000n;

const same = (a: unknown, b: string) => String(a ?? '').toLowerCase() === b.toLowerCase();
const big = (value: unknown): bigint => (/^\d+$/.test(String(value ?? '')) ? BigInt(String(value)) : 0n);
const once = <T extends { hash: string; logIndex: number }>(rows: T[]): T[] =>
  [...new Map(rows.map((row) => [`${row.hash.toLowerCase()}:${row.logIndex}`, row])).values()];

type Step = Omit<TradeLine, 'at' | 'tokensRaw' | 'usdcRaw'> & { logIndex: number; tokens: bigint; usdc: bigint | null };

/** The wallet's own event as one step, or null when it belongs to somebody else or to another market. */
function stepOf(event: WalletEvent, wallet: string, market: HistoryInput['market']): (Step & { sure: boolean }) | null {
  const p = (event.payload ?? {}) as Record<string, unknown>;
  const at = { hash: event.hash, block: event.block, logIndex: event.logIndex, sure: true };
  const side: Token = p.yes === true ? 'YES' : 'NO';
  if (event.eventName === 'Bought' && same(p.market, market.marketAddress) && same(p.recipient, wallet)) {
    return { ...at, kind: 'buy', side, tokens: big(p.tokensOut), usdc: big(p.usdcIn), sure: same(p.payer, wallet) };
  }
  if (event.eventName === 'Sold' && same(p.market, market.marketAddress) && same(p.seller, wallet)) {
    return { ...at, kind: 'sell', side, tokens: big(p.tokensIn), usdc: big(p.usdcOut), sure: same(p.recipient, wallet) };
  }
  if (!same(p.marketId, market.marketId) || !same(p.account, wallet)) return null;
  if (event.eventName === 'PairsRedeemed') return { ...at, kind: 'merge', side: 'BOTH', tokens: big(p.amount), usdc: big(p.amount) };
  if (event.eventName === 'WinningsRedeemed') return { ...at, kind: 'claim', side: Number(p.outcome) === 1 ? 'YES' : 'NO', tokens: big(p.amount), usdc: big(p.amount) };
  if (event.eventName === 'VoidRedemption') {
    const [yes, no] = [big(p.yesAmount), big(p.noAmount)];
    return { ...at, kind: 'refund', side: yes > 0n && no > 0n ? 'BOTH' : yes > 0n ? 'YES' : 'NO', tokens: yes + no, usdc: big(p.payout) };
  }
  return null;
}

function statusOf(stage: Stage, held: { yes: bigint; no: bigint }, kinds: Set<TradeKind>): HistoryStatus {
  const holds = held.yes >= DUST || held.no >= DUST;
  if (stage.stage === 'trading') return holds ? 'open' : 'sold';
  if (stage.stage === 'voided' || (stage.stage === 'resolved' && (stage.outcome === 'YES' || stage.outcome === 'NO'))) {
    const claim = claimFor(stage, held.yes, held.no);
    if (claim && claim.payout >= DUST) return stage.stage === 'voided' ? 'refund' : 'won';
    if (kinds.has('claim')) return 'claimed';
    if (kinds.has('refund')) return 'refunded';
    return holds && stage.stage === 'resolved' ? 'lost' : 'sold';
  }
  return holds ? 'waiting' : 'sold';
}

/** The wallet's history in one market, or null when it never had a token there. */
export function buildHistory(input: HistoryInput): HistoryEntry | null {
  const { wallet, market, stage } = input;
  const steps = once(input.events).flatMap((event) => stepOf(event, wallet, market) ?? []);
  const transfers = once(input.transfers)
    .filter((t) => (same(t.token, market.yesToken) || same(t.token, market.noToken)) && same(t.from, wallet) !== same(t.to, wallet));
  const net = netHoldings(wallet, transfers);
  const stored = { yes: net.get(market.yesToken.toLowerCase()) ?? 0n, no: net.get(market.noToken.toLowerCase()) ?? 0n };
  const held = input.held ?? stored;
  if (steps.length === 0 && transfers.length === 0 && held.yes < DUST && held.no < DUST) return null;

  const explained = new Set(steps.map((step) => step.hash.toLowerCase()));
  const moved: Step[] = transfers.filter((t) => !explained.has(t.hash.toLowerCase())).map((t) => ({
    kind: same(t.to, wallet) ? 'received' : 'sent', side: same(t.token, market.yesToken) ? 'YES' : 'NO',
    tokens: BigInt(t.amount), usdc: null, hash: t.hash, block: t.block, logIndex: t.logIndex,
  }));
  const known = moved.length === 0 && steps.every((step) => step.sure) && stored.yes === held.yes && stored.no === held.no;

  const all: Step[] = [...steps, ...moved].sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
  const usdc = (kinds: TradeKind[], side?: Token) => steps.reduce((sum, s) => (kinds.includes(s.kind) && (!side || s.side === side) ? sum + (s.usdc ?? 0n) : sum), 0n);
  const paid = usdc(['buy']);
  const received = usdc(['sell', 'merge', 'claim', 'refund']);

  const sides = (['YES', 'NO'] as const).flatMap((token): HistorySide[] => {
    const holding = token === 'YES' ? held.yes : held.no;
    const bought = steps.reduce((sum, s) => (s.kind === 'buy' && s.side === token ? sum + s.tokens : sum), 0n);
    const touched = moved.some((s) => s.side === token);
    if (bought === 0n && holding < DUST && !touched) return [];
    const cost = usdc(['buy'], token);
    return [{
      token, boughtRaw: bought.toString(), heldRaw: holding.toString(), paidRaw: known ? cost.toString() : null,
      avgPriceMicro: known && bought > 0n ? ((cost * 1_000_000n) / bought).toString() : null,
    }];
  });

  let value: bigint | null = 0n;
  if (stage.stage === 'voided') value = (held.yes + held.no) / 2n;
  else {
    for (const [token, tokens] of [['YES', held.yes], ['NO', held.no]] as const) {
      if (tokens < DUST) continue;
      const part = positionValueRaw(token, tokens, input.yesPrice, stage);
      value = part === null || value === null ? null : value + part;
    }
  }

  const status = statusOf(stage, held, new Set(steps.map((step) => step.kind)));
  const blocks = all.map((step) => step.block);
  return {
    marketId: market.marketId,
    marketAddress: market.marketAddress,
    side: sides.length === 1 ? sides[0].token : 'BOTH',
    status,
    result: stage.stage === 'voided' ? 'CANCELLED' : stage.stage === 'resolved' && (stage.outcome === 'YES' || stage.outcome === 'NO') ? stage.outcome : null,
    sides,
    paidRaw: known ? paid.toString() : null,
    receivedRaw: known ? received.toString() : null,
    valueRaw: value === null ? null : value.toString(),
    pnlRaw: known && value !== null ? (received + value - paid).toString() : null,
    final: status !== 'open' && status !== 'waiting',
    known,
    firstAt: blocks.length ? input.timeOf(blocks[0]) : null,
    lastAt: blocks.length ? input.timeOf(blocks[blocks.length - 1]) : null,
    lastBlock: blocks.length ? blocks[blocks.length - 1] : null,
    trades: all.map(({ kind, side, tokens, usdc: money, hash, block }) => ({
      kind, side, tokensRaw: tokens.toString(), usdcRaw: money === null ? null : money.toString(), hash, block, at: input.timeOf(block),
    })),
  };
}

const dollars = (raw: string) => `$${(Number(raw) / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** What claims and refunds paid, in raw USDC. A claim's own event says it, so it is known even when the cost is not. */
export const claimedRaw = (entry: Pick<HistoryEntry, 'trades'>): string =>
  entry.trades.reduce((sum, trade) => (trade.kind === 'claim' || trade.kind === 'refund' ? sum + BigInt(trade.usdcRaw ?? '0') : sum), 0n).toString();

export const HISTORY_LABEL: Record<HistoryStatus, string> = {
  open: 'Open', waiting: 'Waiting for result', won: 'Won', claimed: 'Claimed', lost: 'Lost', refund: 'Refund ready', refunded: 'Refunded', sold: 'Sold',
};

/** How a market went for this wallet, in one sentence. Null while it is open: the page shows the time left instead. */
export function historyText(entry: Pick<HistoryEntry, 'status' | 'result' | 'side' | 'valueRaw' | 'trades'>): string | null {
  switch (entry.status) {
    case 'open': return null;
    case 'waiting': return 'Trading has closed. The result is not recorded yet.';
    case 'won': return `You won: the result is ${entry.result}. ${dollars(entry.valueRaw ?? '0')} is ready to claim.`;
    case 'claimed': return `You won and claimed ${dollars(claimedRaw(entry))}.`;
    case 'lost': return `You lost: the result is ${entry.result}, so ${entry.side === 'BOTH' ? 'the shares you still hold' : `your ${entry.side} shares`} pay nothing.`;
    case 'refund': return `This market was cancelled. Each share pays $0.50, so ${dollars(entry.valueRaw ?? '0')} is ready to claim.`;
    case 'refunded': return `This market was cancelled and you got ${dollars(claimedRaw(entry))} back.`;
    case 'sold': return `You sold your shares before the result${entry.result === 'YES' || entry.result === 'NO' ? `, which was ${entry.result}` : entry.result ? '. The market was then cancelled' : ''}.`;
  }
}
