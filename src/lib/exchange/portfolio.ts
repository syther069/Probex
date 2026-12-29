/**
 * A wallet's markets on the exchange in the shape the Portfolio's table and history read. Winners are paid by themselves, so
 * there is never anything to claim. A figure that is not known is null, never zero. Pure.
 */
import { factsOf } from '@/lib/market-facts';
import type { HistoryStatus, Token } from '@/lib/trade-history';
import type { PortfolioPosition, SidePosition, Stage } from '@/lib/v2_1-portfolio';
import type { WalletHistoryEntry } from '@/lib/wallet-portfolio';
import { formatUsd } from '@/components/ui/format';
import { statusOf, toListedMarket } from './listed';
import { yesPrice } from './trade';
import type { Holding } from './types';

const text = (v: bigint | null): string | null => (v === null ? null : v.toString());
const dollars = (raw: bigint) => formatUsd(Number(raw) / 1e6);

/** The price of YES in millionths: the middle of the two best waiting orders, as on the Markets page. */
const priceOf = ({ market }: Holding): bigint | null => {
  const price = market.trading ? yesPrice(market.book) : null;
  return price === null ? null : BigInt(Math.round(price * 1e6));
};

/** What tokens are worth: what they pay once the result is final, else at the price now. */
function worth(h: Holding, token: Token, tokens: bigint): bigint | null {
  const { status, outcome } = h.market;
  if (tokens === 0n) return 0n;
  if (status === 'final') return outcome === 'cancelled' ? tokens / 2n : outcome === token.toLowerCase() ? tokens : 0n;
  const price = priceOf(h);
  return price === null ? null : tokens * (token === 'YES' ? price : 1_000_000n - price) / 1_000_000n;
}

function historyStatus(h: Holding): HistoryStatus {
  const { market: { status, outcome }, yes, no } = h;
  const holds = yes + no > 0n;
  if (status !== 'final') return !holds ? 'sold' : statusOf(h.market) === 'OPEN' ? 'open' : 'waiting';
  const payout = h.history?.lines.findLast((l) => l.kind === 'payout');
  if (outcome === 'cancelled') return holds ? 'refund' : payout ? 'refunded' : 'sold';
  if ((outcome === 'yes' ? yes : no) > 0n) return 'won';
  if (payout) return payout.usdc > 0n ? 'claimed' : 'lost';
  return holds ? 'lost' : 'sold';
}

const LABEL: Record<HistoryStatus, string> = {
  open: 'Open', waiting: 'Waiting for the result', won: 'Won, not paid yet', claimed: 'Won and paid', lost: 'Lost', refund: 'Cancelled, not paid yet', refunded: 'Paid back', sold: 'Nothing left',
};

function sentence(h: Holding, status: HistoryStatus): string | null {
  const result = h.market.outcome === 'yes' ? 'YES' : 'NO';
  const due = (['YES', 'NO'] as const).reduce((sum, t) => sum + (worth(h, t, t === 'YES' ? h.yes : h.no) ?? 0n), 0n);
  const paid = h.history?.paidOut ?? 0n;
  const kept = h.history?.lines.findLast((l) => l.kind === 'payout')?.held ? `USDC refused the payment of ${dollars(paid)}, so the exchange keeps it for you.` : null;
  switch (status) {
    case 'open': return null;
    case 'waiting': return 'Trading has ended. The result is not final yet.';
    case 'won': return `You won: the result is ${result}. ${dollars(due)} is on its way to your wallet, you do not have to do anything.`;
    case 'claimed': return kept ? `You won. ${kept}` : `You won, and ${dollars(paid)} was sent to your wallet.`;
    case 'lost': return `You lost: the result is ${result}, so your ${result === 'YES' ? 'NO' : 'YES'} shares pay nothing.`;
    case 'refund': return `This market was cancelled. Each share pays $0.50, and ${dollars(due)} is on its way to your wallet.`;
    case 'refunded': return kept ? `This market was cancelled. ${kept}` : `This market was cancelled, and ${dollars(paid)} was sent to your wallet.`;
    case 'sold': return 'You have no shares left in this market.';
  }
}

const stageOf = ({ market }: Holding): Stage['stage'] => {
  if (market.status === 'final') return market.outcome === 'cancelled' ? 'voided' : 'resolved';
  return market.status === 'settling' ? 'proposed' : statusOf(market) === 'OPEN' ? 'trading' : 'closed';
};

/** One row of the open positions, or null when the wallet holds nothing there that can still pay. */
export function toPosition(h: Holding): PortfolioPosition | null {
  const status = historyStatus(h);
  if (h.yes + h.no === 0n || status === 'lost') return null;
  const { market, history } = h;
  const side = (token: Token): SidePosition | null => {
    const tokens = token === 'YES' ? h.yes : h.no;
    if (tokens === 0n) return null;
    const value = worth(h, token, tokens);
    const past = history && (token === 'YES' ? history.yes : history.no);
    // A merge gives money back for both sides together, so the profit of one side is no longer a fact.
    const pnl = past && history.merged === 0n && value !== null ? past.got + value - past.paid - past.fees : null;
    return {
      tokensRaw: tokens.toString(), valueRaw: text(value), costRaw: null, pnlRaw: text(pnl),
      avgPriceMicro: past && past.bought > 0n ? String(past.paid * 1_000_000n / past.bought) : null,
    };
  };
  const price = priceOf(h);
  const result = market.outcome === 'yes' ? 'YES' : 'NO';
  return {
    marketId: market.id, marketAddress: '', question: market.question, stage: stageOf(h), outcome: market.status === 'final' && market.outcome !== 'cancelled' ? result : null,
    disputeDeadline: null, closeTime: market.closeTime, yesPriceMicro: text(price), yes: side('YES'), no: side('NO'), claim: null, facts: factsOf(toListedMarket(market)),
    note: status === 'won' ? `${result} won. The payment is on its way to your wallet.`
      : status === 'refund' ? 'Cancelled. Each share pays $0.50, and it is on its way to your wallet.'
        : market.status === 'settling' ? 'A result is proposed or disputed. It is not final yet.' : undefined,
  };
}

/** The wallet's story in one market, or null when nothing happened there yet. */
export function toHistory(h: Holding): WalletHistoryEntry | null {
  const { market, history } = h;
  if (history?.lines.length === 0) return null;
  const status = historyStatus(h);
  const values = [worth(h, 'YES', h.yes), worth(h, 'NO', h.no)];
  const value = values[0] === null || values[1] === null ? null : values[0] + values[1];
  const paid = history && history.yes.paid + history.no.paid;
  const fees = history && history.yes.fees + history.no.fees;
  const received = history && history.yes.got + history.no.got + history.merged + history.paidOut;
  const sides = (['YES', 'NO'] as const).flatMap((token) => {
    const held = token === 'YES' ? h.yes : h.no;
    const past = history && (token === 'YES' ? history.yes : history.no);
    if (held === 0n && !past?.bought) return [];
    return [{
      token, boughtRaw: String(past?.bought ?? 0n), heldRaw: held.toString(), paidRaw: text(past && past.paid),
      avgPriceMicro: past && past.bought > 0n ? String(past.paid * 1_000_000n / past.bought) : null,
    }];
  });
  const lines = history?.lines ?? [];
  return {
    marketId: market.id, marketAddress: '', side: sides.length === 1 ? sides[0].token : 'BOTH', status,
    result: market.status !== 'final' ? null : market.outcome === 'cancelled' ? 'CANCELLED' : market.outcome === 'yes' ? 'YES' : 'NO',
    sides, paidRaw: text(paid), receivedRaw: text(received), feesRaw: text(fees), valueRaw: text(value),
    pnlRaw: paid === null || fees === null || received === null || value === null ? null : String(received + value - paid - fees),
    final: market.status === 'final' || h.yes + h.no === 0n, known: history !== null,
    // With older lines left out, the first one here is not the first one there was.
    firstAt: history && history.older === 0 ? lines[0].at : null, lastAt: lines.at(-1)?.at ?? null, lastBlock: null,
    trades: lines.filter((l) => l.kind !== 'payout' || l.usdc > 0n).map((l) => ({
      kind: l.kind, side: l.yes > 0n && l.no > 0n ? 'BOTH' : l.yes > 0n ? 'YES' : 'NO', tokensRaw: String(l.kind === 'merge' ? l.yes : l.yes + l.no),
      usdcRaw: l.usdc.toString(), feeRaw: l.fee.toString(), hash: l.tx, block: 0, at: l.at,
    })),
    older: history?.older ?? 0, words: { label: LABEL[status], text: sentence(h, status) }, facts: factsOf(toListedMarket(market)),
  };
}
