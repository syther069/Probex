import type { SerializableMarket } from './types';
import { aiForecastYes, followSideOf, hasArcSignalForecast, type AnalysisLike } from './market-display';
import { aiPicksYes } from './market-insight';

/**
 * Market list ordering (rebuild plan Phase 2). Every comparison uses one kind of number:
 *   - confidence: the model's self-rating, only for a real ArcSignal forecast;
 *   - disagreement: the AI forecast (YES probability) against the market YES number;
 *   - imbalance: V1 pool skew. V2 markets have no pools, so they get no score.
 * For disagreement a V2 market uses the live price the list read from its AMM (livePrice); without one it has no score.
 * A market without a score sorts last, never as a fake 50/50. Pure functions, no I/O.
 */
export type MarketSortKey = 'closingSoon' | 'liquidity' | 'active' | 'newest' | 'confidence' | 'disagreement' | 'imbalance';

/** Display label for each sort key. */
export const MARKET_SORT_LABELS: Record<MarketSortKey, string> = {
  closingSoon: 'Closing soon',
  liquidity: 'Liquidity',
  active: 'Most active',
  newest: 'New',
  confidence: 'AI confidence',
  disagreement: 'Biggest AI gap',
  imbalance: 'Imbalance',
};

/** The exchange on mainnet has no AI forecast, no pools and no opening time, so only these say something there. */
const EXCHANGE_SORTS: readonly MarketSortKey[] = ['closingSoon', 'liquidity'];
export const sortsOf = (exchange: boolean): readonly MarketSortKey[] => (exchange ? EXCHANGE_SORTS : Object.keys(MARKET_SORT_LABELS) as MarketSortKey[]);
export const defaultSort = (exchange: boolean): MarketSortKey => (exchange ? 'closingSoon' : 'disagreement');

export type SortableMarket = Pick<SerializableMarket, 'protocolVersion' | 'followPool' | 'fadePool' | 'resolutionTime' | 'openedAt'> & {
  analysis?: SerializableMarket['analysis'];
  totalLiquidityNum: number;
};

const big = (v: string | undefined) => {
  try {
    return BigInt(v || '0');
  } catch {
    return 0n;
  }
};
const analysisOf = (m: SortableMarket) => m.analysis as AnalysisLike;

/** V1 YES-side pool share (0–1), mapped by the AI pick; null for V2 (no price in the list) or empty pools. */
export function marketYesShare(m: SortableMarket): number | null {
  if (m.protocolVersion === 2) return null;
  const follow = big(m.followPool);
  const fade = big(m.fadePool);
  const total = follow + fade;
  if (total <= 0n) return null;
  const yesPool = aiPicksYes(followSideOf(m.analysis)) ? follow : fade;
  return Number((yesPool * 10_000n) / total) / 10_000;
}

export function confidenceScore(m: SortableMarket): number | null {
  if (!hasArcSignalForecast(analysisOf(m))) return null;
  const c = Number(m.analysis?.confidence);
  return Number.isFinite(c) ? c : null;
}

/** Live YES price (0–1) the list read for a V2 market, or null when it has none. */
export type LivePrice = (m: SortableMarket) => number | null;

export function disagreementScore(m: SortableMarket, livePrice?: LivePrice): number | null {
  const ai = aiForecastYes(analysisOf(m));
  const market = m.protocolVersion === 2 ? (livePrice?.(m) ?? null) : marketYesShare(m);
  return ai === null || market === null ? null : Math.abs(ai - market);
}

export function imbalanceScore(m: SortableMarket): number | null {
  const share = marketYesShare(m);
  return share === null ? null : Math.abs(share - 0.5);
}

/** Descending by score; markets without a score last. With tieBreak, equal scores keep a stable order. */
function byScoreDesc(score: (m: SortableMarket) => number | null, tieBreak?: (a: SortableMarket, b: SortableMarket) => number) {
  return (a: SortableMarket, b: SortableMarket) => {
    const sa = score(a);
    const sb = score(b);
    if (sa === null && sb === null) return tieBreak?.(a, b) ?? 0;
    if (sa === null) return 1;
    if (sb === null) return -1;
    return (sb - sa) || (tieBreak?.(a, b) ?? 0);
  };
}
const nearestClose = (a: SortableMarket, b: SortableMarket) => a.resolutionTime - b.resolutionTime;

export function compareMarkets(key: MarketSortKey, livePrice?: LivePrice) {
  switch (key) {
    case 'liquidity':
      return (a: SortableMarket, b: SortableMarket) => b.totalLiquidityNum - a.totalLiquidityNum;
    case 'active': {
      const byConfidence = byScoreDesc(confidenceScore);
      return (a: SortableMarket, b: SortableMarket) => (b.totalLiquidityNum - a.totalLiquidityNum) || byConfidence(a, b);
    }
    case 'newest':
      return (a: SortableMarket, b: SortableMarket) => (b.openedAt || b.resolutionTime) - (a.openedAt || a.resolutionTime);
    case 'confidence':
      return byScoreDesc(confidenceScore);
    case 'disagreement':
      return byScoreDesc((m) => disagreementScore(m, livePrice), nearestClose);
    case 'imbalance':
      return byScoreDesc(imbalanceScore);
    case 'closingSoon':
    default:
      return (a: SortableMarket, b: SortableMarket) => a.resolutionTime - b.resolutionTime;
  }
}

/** External venue markets: rank by activity only. The keyword-heuristic signalEdge is not used. */
export function externalMarketScore(m: { volume?: number; liquidity?: number }): number {
  return (m.volume ?? 0) * 1.5 + (m.liquidity ?? 0);
}
