import type { ArcSignalLiveMarket, LiveMarketCategory, LiveMarketSource } from './liveMarketTypes';
import { oddsGap } from './venue-match';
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

type OtherVenue = NonNullable<ArcSignalLiveMarket['otherVenues']>[number];

/**
 * `confirmedVenues`: the other venues the operator confirmed ask the same question. Only then are they stored, so the
 * public odds-gap badge never shows an unconfirmed automatic match.
 */
export function promotionAnalysis(market: ArcSignalLiveMarket, opts: { confirmedVenues?: OtherVenue[] } = {}) {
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
    ...(opts.confirmedVenues?.length && priced ? {
      otherVenues: opts.confirmedVenues,
      oddsGapAtPublish: oddsGap({ members: [
        { source: market.source, price: market.marketProbability, liveMarketId: market.id, url: market.sourceUrl },
        ...opts.confirmedVenues,
      ] })?.gapPoints ?? null,
    } : {}),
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

/**
 * Venues for the public odds-gap badge on a mirrored Arc market: today's prices from the live listing when the venue
 * still lists the market (the kept market carries the other venues' current prices), else the prices stored at publish.
 * Empty when no confirmed match was stored.
 */
export function liveOddsVenues(
  stored: { source: LiveMarketSource; liveMarketId: string; venuePrice: number | null | undefined; otherVenues?: OtherVenue[] },
  live: ArcSignalLiveMarket[],
): { source: LiveMarketSource; price: number }[] {
  if (!stored.otherVenues?.length) return [];
  const current = live.find((market) => market.id === stored.liveMarketId);
  const primaryPrice = current?.marketProbability ?? stored.venuePrice;
  if (primaryPrice === null || primaryPrice === undefined || !Number.isFinite(primaryPrice)) return [];
  return [
    { source: stored.source, price: primaryPrice },
    ...stored.otherVenues.map((venue) => ({
      source: venue.source,
      price: current?.otherVenues?.find((v) => v.liveMarketId === venue.liveMarketId)?.price ?? venue.price,
    })),
  ];
}

/** Resolves to `fallback` if `work` takes longer than `ms` or fails (the market page must not wait on the venues). */
export function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    work.then((value) => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(fallback); });
  });
}
