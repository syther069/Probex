import { describe, expect, it } from 'vitest';
import {
  kalshiCategory,
  normalizeKalshiEvents,
  normalizeKalshiMarket,
  normalizeManifoldMarket,
  normalizePolymarketMarket,
} from '@/lib/markets/liveMarketAggregator';
import kalshiEvents from './fixtures/providers/kalshi-events.json';
import kalshiParlay from './fixtures/providers/kalshi-markets-parlay.json';
import polymarketMarkets from './fixtures/providers/polymarket-markets.json';
import manifoldSearch from './fixtures/providers/manifold-search.json';

// Recorded 2026-11-24 from the public, no-key endpoints (api.elections.kalshi.com, gamma-api.polymarket.com,
// api.manifold.markets). Kalshi now sends prices as `*_dollars` decimal strings and sizes as `*_fp` strings.

describe('Kalshi adapter (public API, no key)', () => {
  const markets = normalizeKalshiEvents(kalshiEvents as never);

  it('maps Kalshi categories: Elections/Politics → politics, Economics/Financials → economics, Science and Technology → technology', () => {
    expect(kalshiCategory('Elections')).toBe('politics');
    expect(kalshiCategory('Politics')).toBe('politics');
    expect(kalshiCategory('Economics')).toBe('economics');
    expect(kalshiCategory('Financials')).toBe('economics');
    expect(kalshiCategory('Science and Technology')).toBe('technology');
    expect(kalshiCategory('Sports')).toBeNull();
    expect(kalshiCategory('Climate and Weather')).toBeNull();
  });

  it('turns each child of a multi-market event into its own market, and drops Sports', () => {
    const ids = markets.map((m) => m.id);
    expect(ids).toEqual(expect.arrayContaining([
      'kalshi:KXNEXTNATOSECGEN-99-KIOH', 'kalshi:KXNEXTNATOSECGEN-99-KKAL', 'kalshi:KXNEXTNATOSECGEN-99-BWAL', 'kalshi:KXELONMARS-99',
    ]));
    expect(ids.some((id) => id.includes('KXWCCAREERGOALS'))).toBe(false);
  });

  it('parses dollar-string prices (bid/ask mid) and fp sizes', () => {
    const kallas = markets.find((m) => m.id === 'kalshi:KXNEXTNATOSECGEN-99-KKAL')!;
    expect(kallas.category).toBe('politics');
    expect(kallas.question).toBe('Will Kaja Kallas be the next Secretary General of NATO?');
    expect(kallas.marketProbability).toBeCloseTo(0.155, 3);
    expect(kallas.volume).toBeCloseTo(1975.86, 2);
    expect(kallas.liquidity).toBeCloseTo(1182.08, 2);
    expect(kallas.endDate).toBe('2099-01-08T15:00:00Z');
    expect(kallas.sourceUrl).toMatch(/^https:\/\/kalshi\.com\/markets\//);
    expect(markets.find((m) => m.id === 'kalshi:KXELONMARS-99')!.category).toBe('technology');
  });

  it('drops multi-leg parlay markets', () => {
    const parlay = (kalshiParlay as { markets: Record<string, unknown>[] }).markets[0];
    expect(normalizeKalshiMarket(parlay, { category: 'Politics' })).toBeNull();
  });

  it('still reads the old cent fields', () => {
    const old = normalizeKalshiMarket(
      { ticker: 'KXFED-26DEC', title: 'Will the Fed cut rates in December?', yes_bid: 40, yes_ask: 44, volume: 5000, open_interest: 900, market_type: 'binary', close_time: '2026-12-10T19:00:00Z' },
      { category: 'Economics' },
    )!;
    expect(old.marketProbability).toBeCloseTo(0.42, 3);
    expect(old.category).toBe('economics');
    expect(old.volume).toBe(5000);
  });

  it('drops a market with no bid, ask or last trade', () => {
    expect(normalizeKalshiMarket({ ticker: 'X', title: 'Will X happen?', market_type: 'binary' }, { category: 'Politics' })).toBeNull();
  });
});

describe('Polymarket and Manifold adapters on recorded responses', () => {
  it('Polymarket: every recorded market normalizes with a 0–1 YES price and a venue URL, or is filtered by category', () => {
    const out = (polymarketMarkets as Record<string, unknown>[]).map(normalizePolymarketMarket);
    const kept = out.filter((m) => m !== null);
    expect(kept.length).toBeGreaterThan(0);
    for (const m of kept) {
      expect(m!.marketProbability).toBeGreaterThanOrEqual(0);
      expect(m!.marketProbability).toBeLessThanOrEqual(1);
      expect(m!.sourceUrl).toMatch(/^https:\/\/polymarket\.com\//);
    }
  });

  it('Manifold: binary markets normalize with the venue probability', () => {
    const out = (manifoldSearch as Record<string, unknown>[]).map(normalizeManifoldMarket).filter((m) => m !== null);
    expect(out.length).toBeGreaterThan(0);
    const ai = out.find((m) => m!.question.startsWith('In early 2028, will an AI'));
    expect(ai?.marketProbability).toBeCloseTo(0.47, 2);
    expect(ai?.sourceUrl).toMatch(/^https:\/\/manifold\.markets\//);
  });
});

import { pickAcrossVenues } from '@/lib/markets/liveMarketAggregator';
import type { ArcSignalLiveMarket } from '@/lib/markets/liveMarketTypes';

describe('pickAcrossVenues: every working venue keeps a share of the list', () => {
  const mk = (source: ArcSignalLiveMarket['source'], i: number, volume: number) => ({
    id: `${source}:${i}`, source, category: 'politics', title: 'q', question: `q${source}${i}`, outcomes: ['YES', 'NO'],
    marketProbability: 0.5, sourceUrl: 'https://x', volume,
  }) as ArcSignalLiveMarket;

  it('reserves slots per venue even when one venue has far larger volumes (Kalshi counts contracts, Polymarket dollars)', () => {
    const poly = Array.from({ length: 100 }, (_, i) => mk('polymarket', i, 50_000_000 - i));
    const kalshi = Array.from({ length: 100 }, (_, i) => mk('kalshi', i, 5_000 - i));
    const manifold = Array.from({ length: 10 }, (_, i) => mk('manifold', i, 1_000 - i));
    const out = pickAcrossVenues([...poly, ...kalshi, ...manifold], 90);
    expect(out).toHaveLength(90);
    expect(out.filter((m) => m.source === 'kalshi').length).toBeGreaterThanOrEqual(30);
    expect(out.filter((m) => m.source === 'manifold')).toHaveLength(10);
    expect(out.find((m) => m.source === 'kalshi')?.id).toBe('kalshi:0');
  });

  it('gives unused slots to the other venues', () => {
    const poly = Array.from({ length: 100 }, (_, i) => mk('polymarket', i, 1000 - i));
    expect(pickAcrossVenues(poly, 90)).toHaveLength(90);
  });
});

import { normalizeVenueMarket } from '@/lib/markets/liveMarketAggregator';
import kalshiSettledOne from './fixtures/providers/kalshi-market-settled.json';
import polymarketClosedOne from './fixtures/providers/polymarket-market-closed.json';
import manifoldResolvedOne from './fixtures/providers/manifold-market-resolved.json';

describe('normalizeVenueMarket: one market fetched by id right before publishing', () => {
  const events = (kalshiEvents as { events: (Record<string, unknown> & { markets: Record<string, unknown>[] })[] }).events;
  const natoEvent = events[0];

  it('Kalshi: an open market with its event normalizes; a finalized one is not publishable (null)', () => {
    const open = normalizeVenueMarket('kalshi', { market: natoEvent.markets[1] }, natoEvent as never);
    expect(open?.id).toBe('kalshi:KXNEXTNATOSECGEN-99-KKAL');
    expect(normalizeVenueMarket('kalshi', kalshiSettledOne, { category: 'Elections' })).toBeNull();
  });

  it('Polymarket: open normalizes, closed is null', () => {
    const open = (polymarketMarkets as Record<string, unknown>[]).find((m) => normalizePolymarketMarket(m) !== null)!;
    expect(normalizeVenueMarket('polymarket', open)).not.toBeNull();
    expect(normalizeVenueMarket('polymarket', polymarketClosedOne)).toBeNull();
  });

  it('Manifold: open normalizes, resolved is null', () => {
    const open = (manifoldSearch as Record<string, unknown>[]).find((m) => normalizeManifoldMarket(m) !== null)!;
    expect(normalizeVenueMarket('manifold', open)).not.toBeNull();
    expect(normalizeVenueMarket('manifold', manifoldResolvedOne)).toBeNull();
  });
});

describe('final review I5/I7: Kalshi empty books and early close', () => {
  const ev = { category: 'Politics' };
  const base = { ticker: 'KX-E', title: 'Will X happen?', market_type: 'binary', close_time: '2027-01-01T00:00:00Z' };

  it('an empty book (bid 0 / ask 1) uses the last trade, never a fake 50%', () => {
    expect(normalizeKalshiMarket({ ...base, yes_bid_dollars: '0.0000', yes_ask_dollars: '1.0000', last_price_dollars: '0.1300' }, ev)!.marketProbability).toBeCloseTo(0.13, 3);
  });

  it('an empty book with no trade is dropped', () => {
    expect(normalizeKalshiMarket({ ...base, yes_bid_dollars: '0.0000', yes_ask_dollars: '1.0000', last_price_dollars: '0.0000' }, ev)).toBeNull();
  });

  it('a wide spread (over 20 points) uses the last trade', () => {
    expect(normalizeKalshiMarket({ ...base, yes_bid_dollars: '0.1000', yes_ask_dollars: '0.6000', last_price_dollars: '0.2000' }, ev)!.marketProbability).toBeCloseTo(0.2, 3);
  });

  it('carries can_close_early', () => {
    expect(normalizeKalshiMarket({ ...base, yes_bid_dollars: '0.40', yes_ask_dollars: '0.44', can_close_early: true }, ev)!.canCloseEarly).toBe(true);
  });
});
