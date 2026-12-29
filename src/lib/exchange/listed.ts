/** A market of the exchange in the shape the list, the search and the home page read. Nothing in it is made up. */
import type { MarketCategory, MarketOutcome, MarketStatus, SerializableMarket } from '@/lib/types';
import { bestCents, yesPrice } from './trade';
import type { ExchangeMarket } from './types';

export function statusOf(m: Pick<ExchangeMarket, 'status' | 'outcome' | 'now' | 'tradingEnds' | 'closeTime'>): MarketStatus {
  if (m.status === 'final') return m.outcome === 'cancelled' ? 'VOIDED' : 'RESOLVED';
  if (m.status === 'settling' || m.now >= m.closeTime) return 'PENDING_RESOLUTION';
  return m.now >= m.tradingEnds ? 'CLOSED' : 'OPEN';
}

/**
 * Trading ended without a single match. The first match records a market in the contract, so nobody can ever propose a result
 * for this one, and nobody has anything in it.
 */
export const unusedMarket = (m: Pick<ExchangeMarket, 'status' | 'tradingEnds'>, now: number): boolean => m.status === 'new' && now >= m.tradingEnds;

export function toListedMarket(m: ExchangeMarket): SerializableMarket {
  // Without an AI pick the list reads FOLLOW as YES (market-display.ts).
  const outcome: MarketOutcome = m.outcome === 'yes' ? 'FOLLOW' : m.outcome === 'no' ? 'FADE' : m.outcome === 'cancelled' ? 'CANCELLED' : 'PENDING';
  return {
    marketId: m.id, network: 'mainnet', protocolVersion: 2, category: m.category.toUpperCase() as MarketCategory, question: m.question,
    resolutionTime: m.closeTime, followPool: m.locked.toString(), fadePool: '0', resolved: m.status === 'final', outcome, status: statusOf(m),
    exchange: { yesPrice: yesPrice(m.book), buyYesCents: bestCents(m.book, { buy: true, yes: true }), buyNoCents: bestCents(m.book, { buy: true, yes: false }), unused: unusedMarket(m, m.now) },
  };
}
