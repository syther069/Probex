import { describe, expect, it } from 'vitest';
import { promotionQuality } from '@/lib/markets/promotion-quality';
import type { ArcSignalLiveMarket } from '@/lib/markets/liveMarketTypes';

const NOW = Date.parse('2026-11-24T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const good: ArcSignalLiveMarket = {
  id: 'kalshi:KXNEXTNATOSECGEN-99-KKAL', source: 'kalshi', category: 'politics', title: 'Q', question: 'Will Kaja Kallas be the next NATO SG?',
  outcomes: ['YES', 'NO'], marketProbability: 0.4, volume: 5000, liquidity: 2000,
  endDate: new Date(NOW + 30 * DAY).toISOString(), resolutionSource: 'North Atlantic Treaty Organization https://www.nato.int/',
  sourceUrl: 'https://kalshi.com/markets/kxnextnatosecgen', externalMarketId: 'KXNEXTNATOSECGEN-99-KKAL',
};
const level = (market: Partial<ArcSignalLiveMarket>, id: string) =>
  promotionQuality({ ...good, ...market }, NOW).checks.find((c) => c.id === id)?.level;

describe('promotionQuality', () => {
  it('passes a well-formed market with no blocking checks', () => {
    const q = promotionQuality(good, NOW);
    expect(q.blocked).toBe(false);
    expect(q.checks.every((c) => c.level === 'pass')).toBe(true);
  });

  it('close time: missing, under 24h, or over 180 days fails (no "now + 7 days" fallback)', () => {
    expect(level({ endDate: undefined, resolutionDate: undefined }, 'close-time')).toBe('fail');
    expect(level({ endDate: new Date(NOW + 2 * 60 * 60 * 1000).toISOString() }, 'close-time')).toBe('fail');
    expect(level({ endDate: new Date(NOW + 400 * DAY).toISOString() }, 'close-time')).toBe('fail');
    expect(promotionQuality({ ...good, endDate: undefined }, NOW).blocked).toBe(true);
  });

  it('resolution source: missing or the placeholder fails', () => {
    expect(level({ resolutionSource: undefined }, 'resolution-source')).toBe('fail');
    expect(level({ resolutionSource: 'Not reported by source API' }, 'resolution-source')).toBe('fail');
  });

  it('price near 0% or 100% warns (near certain), but does not block', () => {
    expect(level({ marketProbability: 0.99 }, 'price-range')).toBe('warn');
    expect(level({ marketProbability: 0.01 }, 'price-range')).toBe('warn');
    expect(promotionQuality({ ...good, marketProbability: 0.99 }, NOW).blocked).toBe(false);
  });

  it('thin volume warns', () => {
    expect(level({ volume: 10, liquidity: 5 }, 'activity')).toBe('warn');
  });

  it('source URL must be https on the venue domain', () => {
    expect(level({ sourceUrl: 'http://kalshi.com/markets/x' }, 'source-url')).toBe('fail');
    expect(level({ sourceUrl: 'https://evil.example/kalshi' }, 'source-url')).toBe('fail');
    expect(level({ source: 'polymarket', sourceUrl: 'https://polymarket.com/event/x' }, 'source-url')).toBe('pass');
    expect(level({ source: 'manifold', sourceUrl: 'https://manifold.markets/u/q' }, 'source-url')).toBe('pass');
  });

  it('category outside politics/technology/economics fails', () => {
    expect(level({ category: 'crypto' }, 'category')).toBe('fail');
  });

  it('a market already mirrored on Arc fails', () => {
    expect(level({ arcSettlement: { marketId: '0xabc', status: 'PROMOTED' } }, 'not-mirrored')).toBe('fail');
  });

  it('warns (does not block) when the venue can close the market early', () => {
    expect(level({ canCloseEarly: true }, 'early-close')).toBe('warn');
    expect(level({}, 'early-close')).toBe('pass');
  });
});
