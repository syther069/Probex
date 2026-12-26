import type { ArcSignalLiveMarket } from './liveMarketTypes';
import { PROMOTION_CATEGORIES } from './promotion';

/**
 * Quality report for promoting an external venue market onto Arc (rebuild plan Phase 3). Shown to the operator in
 * the owner console and re-run right before publishing. A `fail` blocks approval; a `warn` is shown but allowed.
 * Pure function: no I/O.
 */
export type QualityLevel = 'pass' | 'warn' | 'fail';
export type QualityCheck = { id: string; level: QualityLevel; reason: string };
export type QualityReport = { checks: QualityCheck[]; blocked: boolean };

const HOUR = 60 * 60 * 1000;
const MIN_LEAD_MS = 24 * HOUR;
const MAX_LEAD_MS = 180 * 24 * HOUR;
const PRICE_FLOOR = 0.03;
const PRICE_CEILING = 0.97;
const PLACEHOLDER_SOURCE = /not reported by source api/i;
const VENUE_HOSTS: Record<string, string[]> = {
  polymarket: ['polymarket.com'],
  kalshi: ['kalshi.com'],
  manifold: ['manifold.markets'],
};

export function minVolumeUsd(): number {
  const n = Number(process.env.PROMOTION_MIN_VOLUME_USD || 1000);
  return Number.isFinite(n) && n >= 0 ? n : 1000;
}

/** The venue's exact close time; never a fallback. */
export function promotionCloseTime(market: Pick<ArcSignalLiveMarket, 'endDate' | 'resolutionDate'>): number | null {
  const raw = market.endDate ?? market.resolutionDate;
  const ms = raw ? Date.parse(raw) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

function check(id: string, ok: boolean, reason: string, failLevel: QualityLevel = 'fail'): QualityCheck {
  return { id, level: ok ? 'pass' : failLevel, reason };
}

export function promotionQuality(market: ArcSignalLiveMarket, now = Date.now()): QualityReport {
  const close = promotionCloseTime(market);
  const lead = close === null ? null : close - now;
  const closeReason = close === null
    ? 'The venue reports no close time'
    : lead! < MIN_LEAD_MS ? 'Closes in under 24 hours'
      : lead! > MAX_LEAD_MS ? 'Closes more than 180 days away'
        : `Closes ${new Date(close).toISOString()}`;

  const source = market.resolutionSource?.trim() ?? '';
  const hasSource = source.length > 0 && !PLACEHOLDER_SOURCE.test(source);

  const price = market.marketProbability;
  const priceOk = Number.isFinite(price) && price >= PRICE_FLOOR && price <= PRICE_CEILING;

  const activity = (market.volume ?? 0) + (market.liquidity ?? 0);
  const floor = minVolumeUsd();

  let urlOk = false;
  try {
    const url = new URL(market.sourceUrl);
    const hosts = VENUE_HOSTS[market.source] ?? [];
    urlOk = url.protocol === 'https:' && hosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
  } catch {
    urlOk = false;
  }

  const checks: QualityCheck[] = [
    check('close-time', lead !== null && lead >= MIN_LEAD_MS && lead <= MAX_LEAD_MS, closeReason),
    check('resolution-source', hasSource, hasSource ? `Resolves by: ${source.slice(0, 160)}` : 'The venue reports no resolution source'),
    check('price-range', priceOk, priceOk ? `Venue YES price ${Math.round(price * 100)}%` : `Venue YES price ${Math.round((price || 0) * 100)}%: near certain`, 'warn'),
    check('activity', activity >= floor, `Volume + liquidity ${Math.round(activity).toLocaleString('en-US')} (floor ${floor.toLocaleString('en-US')})`, 'warn'),
    check('source-url', urlOk, urlOk ? 'Links to the venue over https' : 'Source URL is not https on the venue domain'),
    check('category', PROMOTION_CATEGORIES.includes(market.category) && market.outcomes.length === 2,
      `Category ${market.category}${market.outcomes.length === 2 ? '' : ', not binary'}`),
    check('early-close', market.canCloseEarly !== true,
      market.canCloseEarly ? 'The venue can settle early; the Arc market stays open until its close time' : 'Closes at the stated time', 'warn'),
    check('not-mirrored', !market.arcSettlement?.marketId, market.arcSettlement?.marketId ? 'Already mirrored on Arc' : 'Not yet on Arc'),
  ];
  return { checks, blocked: checks.some((c) => c.level === 'fail') };
}
