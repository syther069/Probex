import { sideBuysYes } from '@/lib/market-insight';
import type { ArcSignalLiveMarket, LiveMarketSide } from './liveMarketTypes';

/**
 * Plain facts shown for an external (Polymarket / Kalshi / Manifold) market.
 *
 * External markets carry no model forecast. `attachLiveSignal` in liveMarketAggregator.ts
 * fills aiSuggestedSide / aiConfidence / signalEdge from a keyword rule, so the UI must not
 * present those fields as an AI call, a confidence or a suggested wager. It shows this
 * snapshot instead: the source venue's own price, read as-is.
 */
export type ExternalMarketSnapshot = {
  /** The side the source venue currently prices higher, or null at exactly 50/50 or with no price. */
  leadingSide: LiveMarketSide | null;
  /** The leading side's price as a whole percent (0-100), or null when there is no price. */
  leadingPercent: number | null;
  /** True only when this market has a settlement row for the active chain. */
  mirroredOnArc: boolean;
  settlementLabel: string;
};

export function externalMarketSnapshot(
  market: Pick<ArcSignalLiveMarket, 'marketProbability' | 'arcSettlement'>,
): ExternalMarketSnapshot {
  const p = market.marketProbability;
  const priced = typeof p === 'number' && Number.isFinite(p) && p >= 0 && p <= 1;
  const yesPercent = priced ? Math.round(p * 100) : null;
  let leadingSide: LiveMarketSide | null = null;
  if (yesPercent !== null && yesPercent !== 50) leadingSide = yesPercent > 50 ? 'YES' : 'NO';
  const leadingPercent = yesPercent === null ? null : leadingSide === 'NO' ? 100 - yesPercent : yesPercent;
  const mirroredOnArc = Boolean(market.arcSettlement?.marketId);
  return {
    leadingSide,
    leadingPercent,
    mirroredOnArc,
    settlementLabel: mirroredOnArc ? 'Mirrored on Arc' : 'External odds - read only',
  };
}

/**
 * The trade modal still works in FOLLOW / FADE terms relative to the stored aiSuggestedSide
 * (see sideBuysYes in market-insight.ts). This maps the token the user picked (YES or NO) to
 * the modal side that buys that token, so the visible choice is always the token itself.
 */
export function modalSideForToken(token: LiveMarketSide, aiSuggestedSide: string | undefined | null): 'FOLLOW' | 'FADE' {
  return sideBuysYes('FOLLOW', aiSuggestedSide) === (token === 'YES') ? 'FOLLOW' : 'FADE';
}
