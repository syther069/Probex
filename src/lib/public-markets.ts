/**
 * What counts as a public market. The public lists (home, markets, feed, dashboard, API) show only Probex (V2.1)
 * markets with a real question. Older ArcSignal markets are archived: hidden from lists, never deleted, still
 * reachable by direct link and in Portfolio.
 */

export interface PublicMarketLike {
  marketId: string;
  question?: string | null;
  resolutionTime: number;
  resolved: boolean;
  status?: string;
  protocolVersion?: 1 | 2;
  proof?: { tradingCutoff?: number | null; closedEarlyAt?: number | null } | null;
}

export const ARCHIVED_NOTE_V1 =
  'This is an archived Probex market from the first version of the protocol. V1 is paused, so it cannot be traded.';
export const ARCHIVED_NOTE_V2 =
  'This is an archived Probex market from an earlier version of the protocol. It is not part of the current Probex markets.';

/** The title was never filled in: empty, the generated placeholder, or just the market id. */
export function hasRealQuestion(market: Pick<PublicMarketLike, 'marketId' | 'question'>): boolean {
  const question = (market.question ?? '').trim();
  if (!question) return false;
  if (/^(ArcSignal|Probex) V2 market 0x/i.test(question)) return false;
  return question.toLowerCase() !== market.marketId.toLowerCase();
}

/** V2.1 shares protocol version 2 on chain; a non-null trading cutoff tells it apart (see versionBadge). */
export function isV2_1Market(market: Pick<PublicMarketLike, 'protocolVersion' | 'proof'>): boolean {
  return market.protocolVersion === 2 && market.proof?.tradingCutoff != null;
}

export function isPublicMarket(market: PublicMarketLike): boolean {
  return isV2_1Market(market) && hasRealQuestion(market);
}

function isOpen(market: PublicMarketLike): boolean {
  return !market.resolved && (market.status === undefined || market.status === 'OPEN');
}

/** Open markets first (soonest close first), then closed or settled ones (most recent first). */
export function sortPublicMarkets<T extends PublicMarketLike>(markets: readonly T[]): T[] {
  return [...markets].sort((a, b) => {
    const openA = isOpen(a);
    const openB = isOpen(b);
    if (openA !== openB) return openA ? -1 : 1;
    return openA ? a.resolutionTime - b.resolutionTime : b.resolutionTime - a.resolutionTime;
  });
}

export function publicMarkets<T extends PublicMarketLike>(markets: readonly T[]): T[] {
  return sortPublicMarkets(markets.filter(isPublicMarket));
}

/** The note for a market that is not public. Null when it is a Probex market. */
export function archivedMarketNote(market: PublicMarketLike): string | null {
  if (isV2_1Market(market)) return null;
  return market.protocolVersion === 2 ? ARCHIVED_NOTE_V2 : ARCHIVED_NOTE_V1;
}
