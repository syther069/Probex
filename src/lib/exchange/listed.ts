/** A market of the exchange in the shape the list, the search and the home page read. Nothing in it is made up. */
import { followSideOf } from '@/lib/market-display';
import type { ForecastSummary } from '@/lib/signal-intelligence/forecast-summary';
import type { MarketCategory, MarketStatus, SerializableMarket } from '@/lib/types';
import { outcomeFromV2, withEventForecast } from '@/lib/event-analysis';
import { bestCents, yesPrice } from './trade';
import type { ExchangeMarket } from './types';

const RESULT = { yes: 'YES', no: 'NO', cancelled: 'UNDETERMINED' } as const;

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

/** `forecast`: the stored AI forecast (database.ts), where there is one. It is put in as on testnet. */
export function toListedMarket(m: ExchangeMarket, forecast?: ForecastSummary): SerializableMarket {
  const analysis = withEventForecast(undefined, forecast);
  const outcome = outcomeFromV2(m.outcome && RESULT[m.outcome], followSideOf(analysis));
  return {
    marketId: m.id, network: 'mainnet', protocolVersion: 2, category: m.category.toUpperCase() as MarketCategory, question: m.question,
    resolutionTime: m.closeTime, followPool: m.locked.toString(), fadePool: '0', resolved: m.status === 'final', outcome, status: statusOf(m), analysis,
    exchange: { yesPrice: yesPrice(m.book), buyYesCents: bestCents(m.book, { buy: true, yes: true }), buyNoCents: bestCents(m.book, { buy: true, yes: false }), unused: unusedMarket(m, m.now) },
  };
}
