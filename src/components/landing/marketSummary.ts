import type { SerializableMarket } from '@/lib/markets';
import { aiForecastYes, aiPickLabel, hasArcSignalForecast } from '@/lib/market-display';
import { agreementLabel } from '@/lib/signal-intelligence/forecast-summary';

export type LandingMarket = {
  id: string;
  href: string;
  question: string;
  category: string;
  /** AI YES probability 0..1, or null when there is no Probex forecast. */
  aiYes: number | null;
  aiPick: 'YES' | 'NO' | null;
  agreement: string | null;
  closes: string;
};

const closeFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' });

export function toLandingMarket(m: SerializableMarket): LandingMarket {
  const forecast = hasArcSignalForecast(m.analysis);
  const agreement = forecast ? m.analysis?.agreement : undefined;
  const category = String(m.category ?? '');
  return {
    id: m.marketId,
    href: `/market/${encodeURIComponent(m.marketId)}`,
    question: m.question || m.marketId,
    category: category ? category.charAt(0) + category.slice(1).toLowerCase() : 'Market',
    aiYes: aiForecastYes(m.analysis),
    aiPick: forecast ? aiPickLabel(m.analysis?.prediction) : null,
    agreement: agreement ? agreementLabel(agreement) : null,
    closes: Number.isFinite(m.resolutionTime) && m.resolutionTime > 0 ? closeFormat.format(new Date(m.resolutionTime * 1000)) : '—',
  };
}

/** Open markets first, those with a forecast ahead of those without; keeps index order otherwise. */
export function pickLandingMarkets(markets: SerializableMarket[], limit: number): LandingMarket[] {
  const open = markets.filter((m) => !m.resolved && m.status === 'OPEN');
  const pool = open.length ? open : markets;
  const withAi = pool.filter((m) => aiForecastYes(m.analysis) !== null);
  const without = pool.filter((m) => aiForecastYes(m.analysis) === null);
  return [...withAi, ...without].slice(0, limit).map(toLandingMarket);
}
