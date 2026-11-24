import { describe, expect, it } from 'vitest';
import { promotionAnalysis, selectPromotionCandidates, venueThesisYes } from '@/lib/markets/promotion';
import { hasArcSignalForecast } from '@/lib/market-display';
import type { ArcSignalLiveMarket } from '@/lib/markets/liveMarketTypes';

const market = (over: Partial<ArcSignalLiveMarket>): ArcSignalLiveMarket => ({
  id: 'pm-1', source: 'polymarket', category: 'politics', title: 'T', question: 'Will X happen?', outcomes: ['YES', 'NO'],
  marketProbability: 0.35, sourceUrl: 'https://polymarket.com/event/x', volume: 1000, liquidity: 500,
  aiConfidence: 88, signalEdge: 12, aiSuggestedSide: 'YES', aiReason: 'keyword heuristic', ...over,
});

describe('promotionAnalysis: mirrored markets store the venue price, never heuristic values as AI output', () => {
  const a = promotionAnalysis(market({}));

  it('has no prediction, confidence or probability', () => {
    expect(a).not.toHaveProperty('prediction');
    expect(a).not.toHaveProperty('confidence');
    expect(a).not.toHaveProperty('probability');
  });

  it('keeps the venue price and source, and the thesis side as the venue leading side', () => {
    expect(a.source).toBe('polymarket');
    expect(a.venuePrice).toBe(0.35);
    expect(a.thesisSide).toBe('NO');
  });

  it('carries no heuristic text or signal edge', () => {
    const text = JSON.stringify(a);
    expect(text).not.toContain('keyword heuristic');
    expect(text).not.toMatch(/signal edge/i);
    expect(text).not.toContain('deterministic-live-market-signal');
  });

  it('is never read as an ArcSignal forecast', () => {
    expect(hasArcSignalForecast(a)).toBe(false);
  });
});

describe('venueThesisYes: the on-chain thesis parameter follows the venue leading side', () => {
  it('YES above 50%, NO below, YES at exactly 50% or without a price', () => {
    expect(venueThesisYes(market({ marketProbability: 0.7 }))).toBe(true);
    expect(venueThesisYes(market({ marketProbability: 0.3, aiSuggestedSide: 'YES' }))).toBe(false);
    expect(venueThesisYes(market({ marketProbability: 0.5 }))).toBe(true);
    expect(venueThesisYes(market({ marketProbability: Number.NaN }))).toBe(true);
  });
});

describe('selectPromotionCandidates: by volume and liquidity, not signalEdge', () => {
  it('orders by activity and ignores signalEdge', () => {
    const list = [
      market({ id: 'quiet-high-edge', volume: 10, liquidity: 10, signalEdge: 99 }),
      market({ id: 'busy-no-edge', volume: 5000, liquidity: 2000, signalEdge: 0 }),
      market({ id: 'internal', source: 'internal' }),
      market({ id: 'crypto', category: 'crypto' }),
    ];
    expect(selectPromotionCandidates(list, 'all', 5).map((m) => m.id)).toEqual(['busy-no-edge', 'quiet-high-edge']);
  });
});

import { toUiMarket } from '@/lib/ui-market';
import { outcomeFromV2 } from '@/lib/v2-market-adapter';
import type { SerializableMarket } from '@/lib/types';

describe('mirrored markets: follow/fade labels map through the stored thesis side, not a default YES', () => {
  const analysis = promotionAnalysis(market({ marketProbability: 0.3 })); // thesis NO
  const serial = {
    marketId: 'M', protocolVersion: 2, category: 'POLITICS', question: 'Q?', followPool: '0', fadePool: '0',
    resolutionTime: 1, resolved: false, outcome: 'PENDING', status: 'OPEN', analysis,
  } as unknown as SerializableMarket;

  it('toUiMarket uses the thesis side as the follow side, and shows no forecast', () => {
    const ui = toUiMarket(serial);
    expect(ui.agentPick).toBe('NO');
    expect(ui.hasForecast).toBe(false);
  });

  it('outcomeFromV2 labels a YES result as FADE when the thesis side is NO', () => {
    expect(outcomeFromV2('YES', analysis.thesisSide)).toBe('FADE');
  });
});

import { followSideOf } from '@/lib/market-display';

describe('followSideOf: the side the follow pool / FOLLOW trade backs', () => {
  it('the AI pick, else the stored thesis side, else undefined', () => {
    expect(followSideOf({ prediction: 'NO' })).toBe('NO');
    expect(followSideOf({ thesisSide: 'NO' } as never)).toBe('NO');
    expect(followSideOf(undefined)).toBeUndefined();
  });
});

import { liveOddsVenues } from '@/lib/markets/promotion';

describe('promotionAnalysis: confirmed cross-venue match (odds-gap badge)', () => {
  const others = [{ source: 'polymarket' as const, price: 0.41, url: 'https://polymarket.com/event/x', liveMarketId: 'polymarket:1' }];

  it('stores the other venues and the gap at publish only when the operator confirmed the match', () => {
    const confirmed = promotionAnalysis(market({ marketProbability: 0.55 }), { confirmedVenues: others });
    expect(confirmed.otherVenues).toEqual(others);
    expect(confirmed.oddsGapAtPublish).toBe(14);
    const unconfirmed = promotionAnalysis(market({ marketProbability: 0.55 }));
    expect(unconfirmed).not.toHaveProperty('otherVenues');
    expect(hasArcSignalForecast(confirmed)).toBe(false);
  });

  it('liveOddsVenues: today\'s prices from the live listing, falling back to the stored prices', () => {
    const stored = { source: 'kalshi' as const, liveMarketId: 'kalshi:KX', venuePrice: 0.55, otherVenues: others };
    expect(liveOddsVenues(stored, [])).toEqual([{ source: 'kalshi', price: 0.55 }, { source: 'polymarket', price: 0.41 }]);
    const liveNow = [market({ id: 'kalshi:KX', source: 'kalshi', marketProbability: 0.6, otherVenues: [{ ...others[0], price: 0.38 }] })];
    expect(liveOddsVenues(stored, liveNow)).toEqual([{ source: 'kalshi', price: 0.6 }, { source: 'polymarket', price: 0.38 }]);
    expect(liveOddsVenues({ ...stored, otherVenues: [] }, liveNow)).toEqual([]);
  });
});

import { withTimeout } from '@/lib/markets/promotion';

describe('final review I6: the market page never waits long on the venues', () => {
  it('resolves to the fallback when the work is slow or fails, and to the value when it is fast', async () => {
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 200));
    expect(await withTimeout(slow, 20, 'fallback')).toBe('fallback');
    expect(await withTimeout(Promise.resolve('fast'), 20, 'fallback')).toBe('fast');
    expect(await withTimeout(Promise.reject(new Error('x')), 20, 'fallback')).toBe('fallback');
  });
});
