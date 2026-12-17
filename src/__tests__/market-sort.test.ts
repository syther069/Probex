import { describe, expect, it } from 'vitest';
import {
  compareMarkets, disagreementScore, externalMarketScore, imbalanceScore, marketYesShare, type SortableMarket,
} from '@/lib/market-sort';

const m = (over: Partial<SortableMarket> & { id: string }): SortableMarket & { id: string } => ({
  protocolVersion: 1, followPool: '0', fadePool: '0', resolutionTime: 100, totalLiquidityNum: 0, ...over,
});
const order = (list: Array<SortableMarket & { id: string }>, key: Parameters<typeof compareMarkets>[0]) =>
  [...list].sort(compareMarkets(key)).map((x) => x.id);

describe('marketYesShare: the market YES number (0–1) the list can compare', () => {
  it('V1: pool share mapped by the AI pick (AI NO: the fade pool backs YES)', () => {
    expect(marketYesShare(m({ id: 'a', followPool: '30000000', fadePool: '70000000', analysis: { prediction: 'NO' } as never }))).toBeCloseTo(0.7);
  });
  it('V1 with no stakes and every V2 market: null (the list has no V2 price), never a fake 0.5', () => {
    expect(marketYesShare(m({ id: 'a' }))).toBeNull();
    expect(marketYesShare(m({ id: 'b', protocolVersion: 2, followPool: '25000000', fadePool: '25000000' }))).toBeNull();
  });
});

describe('compareMarkets', () => {
  const real = (confidence: number, probability = 50, prediction = 'YES') => ({ prediction, probability, confidence }) as never;
  const heuristic = { prediction: 'YES', confidence: 95, provenance: { model: 'deterministic-live-market-signal' } } as never;
  const mirrored = { prediction: 'YES', confidence: 99, source: 'polymarket' } as never;

  it('confidence: only real forecasts rank by confidence; heuristic and mirrored markets rank last', () => {
    expect(order([
      m({ id: 'heur', analysis: heuristic }), m({ id: 'low', analysis: real(60) }),
      m({ id: 'mirror', analysis: mirrored }), m({ id: 'high', analysis: real(80) }),
    ], 'confidence').slice(0, 2)).toEqual(['high', 'low']);
  });

  it('disagreement: AI forecast vs market YES share, not confidence', () => {
    // AI says 90% YES; pools put YES at 20% → gap 0.7. AI says 50%; pools put YES at 40% → gap 0.1.
    const big = m({ id: 'big', followPool: '20000000', fadePool: '80000000', analysis: real(10, 90) });
    const small = m({ id: 'small', followPool: '40000000', fadePool: '60000000', analysis: real(99, 50) });
    const v2 = m({ id: 'v2', protocolVersion: 2, followPool: '1', fadePool: '1', analysis: real(99, 99) });
    expect(disagreementScore(big)).toBeCloseTo(0.7);
    expect(order([small, v2, big], 'disagreement')).toEqual(['big', 'small', 'v2']);
  });

  it('disagreement: ranks V2 markets by the live price when the list has one', () => {
    // AI 56% vs live price 90% → gap 0.34; AI 52% vs 50% → gap 0.02; no live price → last.
    const fomc = m({ id: 'fomc', protocolVersion: 2, followPool: '1', analysis: real(70, 56) });
    const cpi = m({ id: 'cpi', protocolVersion: 2, followPool: '1', analysis: real(70, 52) });
    const unknown = m({ id: 'unknown', protocolVersion: 2, followPool: '1', analysis: real(70, 99) });
    const prices: Record<string, number> = { fomc: 0.9, cpi: 0.5 };
    const live = (x: SortableMarket) => prices[(x as unknown as { id: string }).id] ?? null;
    expect(disagreementScore(fomc, live)).toBeCloseTo(0.34);
    expect([cpi, unknown, fomc].sort(compareMarkets('disagreement', live)).map((x) => x.id)).toEqual(['fomc', 'cpi', 'unknown']);
  });

  it('disagreement: equal gaps keep a stable order, nearest close first', () => {
    const late = m({ id: 'late', protocolVersion: 2, resolutionTime: 300, analysis: real(70, 60) });
    const soon = m({ id: 'soon', protocolVersion: 2, resolutionTime: 200, analysis: real(70, 60) });
    const live = () => 0.5;
    expect([late, soon].sort(compareMarkets('disagreement', live)).map((x) => x.id)).toEqual(['soon', 'late']);
  });

  it('imbalance: V1 pools only; V2 (no pools) ranks last instead of as 50/50', () => {
    const skewed = m({ id: 'skewed', followPool: '90000000', fadePool: '10000000', analysis: real(60) });
    const even = m({ id: 'even', followPool: '50000000', fadePool: '50000000', analysis: real(60) });
    const v2 = m({ id: 'v2', protocolVersion: 2, followPool: '50000000', fadePool: '0' });
    expect(imbalanceScore(v2)).toBeNull();
    expect(order([v2, even, skewed], 'imbalance')).toEqual(['skewed', 'even', 'v2']);
  });

  it('active: liquidity first, then real-forecast confidence only', () => {
    expect(order([
      m({ id: 'heur', totalLiquidityNum: 5, analysis: heuristic }),
      m({ id: 'real', totalLiquidityNum: 5, analysis: real(60) }),
      m({ id: 'big', totalLiquidityNum: 9 }),
    ], 'active')).toEqual(['big', 'real', 'heur']);
  });

  it('closingSoon and liquidity keep their simple orders', () => {
    const list = [m({ id: 'late', resolutionTime: 300, totalLiquidityNum: 1 }), m({ id: 'soon', resolutionTime: 100, totalLiquidityNum: 2 })];
    expect(order(list, 'closingSoon')).toEqual(['soon', 'late']);
    expect(order(list, 'liquidity')).toEqual(['soon', 'late']);
  });
});

describe('externalMarketScore: volume and liquidity only, no heuristic signalEdge', () => {
  it('ignores signalEdge', () => {
    expect(externalMarketScore({ volume: 100, liquidity: 50, signalEdge: 0.9 } as never)).toBe(200);
  });
});
