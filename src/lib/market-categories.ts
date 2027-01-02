/**
 * Market page categories. Each market sits in exactly one: X Intents is a category of its own (whatever the topic),
 * everything else is filed by topic. Polymarket is not shown on the markets page at all (owner decision, 2026-12-17).
 * Only categories with markets are offered as filters.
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
  | 'culture';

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
];

const TOPICS: Record<string, MarketCategoryKey> = {
  CRYPTO: 'crypto',
  POLITICS: 'politics',
  ECONOMICS: 'economics',
  TECHNOLOGY: 'technology',
  SPORTS: 'sports',
  FOOTBALL: 'sports', // the old name, on finished markets from 2026
  CULTURE: 'culture',
};

const topic = (category: string | null | undefined): MarketCategoryKey =>
  TOPICS[String(category ?? '').toUpperCase()] ?? 'crypto';

/** A market's topic, whatever its source (X Intents markets have a topic too). */
export const marketTopic = (category: string | null | undefined): MarketCategoryKey => topic(category);

export function probexMarketCategory(market: {
  category: string;
  analysis?: { source?: string | null } | null;
}): MarketCategoryKey {
  const source = market.analysis?.source;
  if (source === X_INTENT_SOURCE) return 'x-intents';
  return topic(market.category);
}

/** External venue market's category, or null for a source the markets page does not show (Polymarket). */
export function liveMarketCategory(market: { source: string; category: string }): MarketCategoryKey | null {
  return market.source === 'polymarket' ? null : topic(market.category);
}

/** All, then each category that has at least one market (or is selected), in display order. */
export function availableCategories(present: Iterable<MarketCategoryKey>, selected: MarketCategoryKey): MarketCategoryOption[] {
  const keys = new Set(present);
  return MARKET_CATEGORIES.filter((c) => c.key === 'all' || c.key === selected || keys.has(c.key));
}
