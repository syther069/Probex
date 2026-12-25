import type { ChipTone } from '@/components/ui/Chip';
import { closesInLabel } from './market-scale';
import { followSideOf, winningToken, type Token } from './market-display';
import type { SerializableMarket } from './types';

/** What the Portfolio says about a market, taken from the same record the Markets page shows. */
export type MarketFacts = {
  question: string;
  category: string;
  /** Unix seconds. */
  closeTime: number;
  resolved: boolean;
  status: SerializableMarket['status'];
  result: Token | 'CANCELLED' | null;
};

export const factsOf = (market: SerializableMarket): MarketFacts => ({
  question: market.question || market.marketId, category: market.category, closeTime: market.resolutionTime, resolved: market.resolved, status: market.status,
  result: market.outcome === 'CANCELLED' ? 'CANCELLED' : winningToken(market.outcome, followSideOf(market.analysis)),
});

/**
 * The chip and the time line of a market, in the words of the Markets page (MarketRow.tsx). `market-facts.test.tsx` renders
 * both and fails when they differ. `label` is null for an open market, which has no chip there.
 */
export function marketStatusText(facts: MarketFacts, now: number): { label: string | null; tone: ChipTone; time: string } {
  if (facts.resolved || facts.status === 'RESOLVED') {
    return facts.result === 'CANCELLED'
      ? { label: 'Cancelled', tone: 'neutral', time: 'Settled' }
      : { label: 'Resolved', tone: 'info', time: facts.result ? `${facts.result} won` : 'Settled' };
  }
  if (facts.status === 'PENDING_RESOLUTION' || facts.closeTime <= now) return { label: 'Pending resolution', tone: 'warning', time: 'Awaiting result' };
  if (facts.status === 'CLOSED') return { label: 'Closed', tone: 'warning', time: 'Closed' };
  return { label: null, tone: 'neutral', time: closesInLabel(facts.closeTime - now) };
}

/** A share price as the Markets page writes it: "62¢" for YES and "38¢" for NO, always adding up to 100. */
export function centsOf(yesPrice: number | null, token: Token): string | null {
  if (yesPrice === null || !Number.isFinite(yesPrice) || yesPrice < 0 || yesPrice > 1) return null;
  const yes = Math.round(yesPrice * 100);
  return `${token === 'YES' ? yes : 100 - yes}¢`;
}
