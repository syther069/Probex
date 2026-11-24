import type { ArcSignalLiveMarket, LiveMarketCategory } from './liveMarketTypes';
import { externalMarketScore } from '@/lib/market-sort';

/**
 * Promotion of external venue markets into ArcSignal V2 (rebuild plan Phase 2). A mirrored market carries the venue's
 * price and source, never an AI pick, confidence or probability: those used to come from a keyword heuristic and were
 * shown as AI output. `hasArcSignalForecast` reads `source` and reports no forecast for these markets.
 */
export const PROMOTION_CATEGORIES: LiveMarketCategory[] = ['politics', 'technology', 'economics'];

/**
 * The V2 contract's `thesisPredictsYes` parameter. The contract only stores it; it does not affect pricing or
 * settlement. It is set to the venue's leading side (YES at 50% or without a price). It is not an AI call.
 */
export function venueThesisYes(market: Pick<ArcSignalLiveMarket, 'marketProbability'>): boolean {
  const p = market.marketProbability;
  return !(Number.isFinite(p) && p < 0.5);
}

export function promotionAnalysis(market: ArcSignalLiveMarket) {
  const priced = Number.isFinite(market.marketProbability) && market.marketProbability >= 0 && market.marketProbability <= 1;
  const thesisSide: 'YES' | 'NO' = venueThesisYes(market) ? 'YES' : 'NO';
  return {
    source: market.source,
    venuePrice: priced ? market.marketProbability : null,
    /** The side stored on chain as the thesis; the UI maps V2 follow/fade labels with it. Not an AI pick. */
    thesisSide,
    summary: `ArcSignal mirrored this ${market.source} market into V2 with an on-chain source commitment.`,
    keyFactors: [
      priced ? `${market.source} YES price ${Math.round(market.marketProbability * 100)}%` : `${market.source} price unavailable`,
      `Resolution source: ${market.resolutionSource ?? 'not reported by source API'}`,
    ],
    sources: [market.sourceUrl, ...(market.contextSources ?? []).map((source) => source.url)],
    generatedAt: new Date().toISOString(),
    oracle: {
      version: 2,
      settlementModel: 'ArcSignal V2 external-source commitment plus optimistic oracle settlement',
      provider: market.source,
      sourceUrl: market.sourceUrl,
      resolutionSource: market.resolutionSource ?? null,
    },
  };
}

export function selectPromotionCandidates(markets: ArcSignalLiveMarket[], category: LiveMarketCategory | 'all', limit: number) {
  return markets
    .filter((market) => PROMOTION_CATEGORIES.includes(market.category))
    .filter((market) => category === 'all' || market.category === category)
    .filter((market) => market.source !== 'internal' && market.sourceUrl && market.sourceUrl !== '#')
    .sort((a, b) => externalMarketScore(b) - externalMarketScore(a))
    .slice(0, limit);
}
