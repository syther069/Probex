/**
 * Market page categories. Each market sits in exactly one: X Intents and Polymarket are categories of their own
 * (whatever the topic), everything else is filed by topic. Only categories with markets are offered as filters.
 */
import { X_INTENT_SOURCE } from '@/lib/market-display';

export type MarketCategoryKey =
  | 'all'
  | 'x-intents'
  | 'crypto'
  | 'politics'
  | 'economics'
  | 'technology'
  | 'sports'
  | 'culture'
  | 'polymarket';

export type MarketCategoryOption = { key: MarketCategoryKey; label: string };

/** Display order. X Intents, the core feature, comes first after All. */
export const MARKET_CATEGORIES: MarketCategoryOption[] = [
  { key: 'all', label: 'All' },
  { key: 'x-intents', label: 'X Intents' },
  { key: 'crypto', label: 'Crypto' },
  { key: 'politics', label: 'Politics' },
  { key: 'economics', label: 'Economics' },
  { key: 'technology', label: 'Technology' },
  { key: 'sports', label: 'Sports' },
  { key: 'culture', label: 'Culture' },
  { key: 'polymarket', label: 'Polymarket' },
];

const TOPICS: Record<string, MarketCategoryKey> = {
  CRYPTO: 'crypto',
  POLITICS: 'politics',
  ECONOMICS: 'economics',
  TECHNOLOGY: 'technology',
  SPORTS: 'sports',
  FOOTBALL: 'sports',
  CULTURE: 'culture',
};

const topic = (category: string | null | undefined): MarketCategoryKey =>
  TOPICS[String(category ?? '').toUpperCase()] ?? 'crypto';

export function probexMarketCategory(market: {
  category: string;
  analysis?: { source?: string | null } | null;
}): MarketCategoryKey {
  const source = market.analysis?.source;
  if (source === X_INTENT_SOURCE) return 'x-intents';
  if (source === 'polymarket') return 'polymarket';
  return topic(market.category);
}

export function liveMarketCategory(market: { source: string; category: string }): MarketCategoryKey {
  return market.source === 'polymarket' ? 'polymarket' : topic(market.category);
}

/** All, then each category that has at least one market (or is selected), in display order. */
export function availableCategories(present: Iterable<MarketCategoryKey>, selected: MarketCategoryKey): MarketCategoryOption[] {
  const keys = new Set(present);
  return MARKET_CATEGORIES.filter((c) => c.key === 'all' || c.key === selected || keys.has(c.key));
}
