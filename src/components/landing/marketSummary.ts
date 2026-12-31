import type { SerializableMarket } from '@/lib/markets';
import { aiForecastYes, hasArcSignalForecast } from '@/lib/market-display';
import { tradingStatus } from '@/lib/v2_1-trade';
import { agreementLabel } from '@/lib/signal-intelligence/forecast-summary';

export type LandingMarket = {
  id: string;
  href: string;
  question: string;
  category: string;
  /** AI YES probability 0..1, or null when there is no Probex forecast. */
  aiYes: number | null;
  amm: `0x${string}` | null;
  /** The price from the orders of the exchange, 0..1. Null for a pool, whose price is read from Arc, and without orders. */
  price: number | null;
  contract: string | null;
  liveness: number | null;
  agreement: string | null;
  closes: string;
};

const closeFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' });

export function toLandingMarket(m: SerializableMarket): LandingMarket {
  const forecast = hasArcSignalForecast(m.analysis);
  const agreement = forecast ? m.analysis?.agreement : undefined;
  const category = String(m.category ?? '');
  const address = m.proof?.marketAddress ?? m.contractAddress;
  return {
    id: m.marketId,
    href: `/market/${encodeURIComponent(m.marketId)}`,
    question: m.question || m.marketId,
    category: category ? category.charAt(0) + category.slice(1).toLowerCase() : 'Market',
    aiYes: aiForecastYes(m.analysis),
    contract: address && /^0x[\da-f]{40}$/i.test(address) ? address : null,
    liveness: m.proof?.liveness && m.proof.liveness > 0 ? m.proof.liveness : null,
    amm: m.proof?.ammAddress && /^0x[\da-f]{40}$/i.test(m.proof.ammAddress)
      ? m.proof.ammAddress as `0x${string}` : null,
    price: m.exchange?.yesPrice ?? null,
    agreement: agreement ? agreementLabel(agreement) : null,
    closes: Number.isFinite(m.resolutionTime) && m.resolutionTime > 0 ? closeFormat.format(new Date(m.resolutionTime * 1000)) : '—',
  };
}

/** Open markets first, those with a forecast ahead of those without; keeps index order otherwise. */
export function pickLandingMarkets(markets: SerializableMarket[], limit: number): LandingMarket[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const pool = markets.filter((m) => !m.resolved && m.status === 'OPEN' && tradingStatus({
    closeTime: m.resolutionTime, tradingCutoff: m.proof?.tradingCutoff ?? 0,
    closedEarlyAt: m.proof?.closedEarlyAt ?? null, nowSec,
  }).open);
  const withAi = pool.filter((m) => aiForecastYes(m.analysis) !== null);
  const without = pool.filter((m) => aiForecastYes(m.analysis) === null);
  return [...withAi, ...without].slice(0, limit).map(toLandingMarket);
}
