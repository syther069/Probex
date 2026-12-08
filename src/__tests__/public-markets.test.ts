import { describe, expect, it } from 'vitest';
import {
  archivedMarketNote, isPublicMarket, publicMarkets, sortPublicMarkets, type PublicMarketLike,
} from '@/lib/public-markets';

const base: PublicMarketLike = {
  marketId: '0xabc0000000000000000000000000000000000000000000000000000000000001',
  question: 'Will the Fed cut rates at the next FOMC meeting?',
  resolutionTime: 1000,
  resolved: false,
  status: 'OPEN',
  protocolVersion: 2,
  proof: { tradingCutoff: 3600 },
};
const m = (over: Partial<PublicMarketLike>): PublicMarketLike => ({ ...base, ...over });

describe('isPublicMarket: only V2.1 (Probex) markets with a real question are public', () => {
  it('V1 market: hidden', () => {
    expect(isPublicMarket(m({ protocolVersion: 1, proof: undefined }))).toBe(false);
    expect(isPublicMarket(m({ protocolVersion: undefined, proof: undefined }))).toBe(false);
  });
  it('V2 (non-V2.1) market with a real question: hidden', () => {
    expect(isPublicMarket(m({ proof: { tradingCutoff: null } }))).toBe(false);
    expect(isPublicMarket(m({ proof: {} }))).toBe(false);
  });
  it('untitled V2 market (placeholder question): hidden', () => {
    expect(isPublicMarket(m({ question: 'ArcSignal V2 market 0xd824c218...', proof: { tradingCutoff: null } }))).toBe(false);
  });
  it('V2.1 market with a placeholder or empty question: hidden', () => {
    expect(isPublicMarket(m({ question: 'ArcSignal V2 market 0xd824c218...' }))).toBe(false);
    expect(isPublicMarket(m({ question: 'Probex V2 market 0xd824c218...' }))).toBe(false);
    expect(isPublicMarket(m({ question: '   ' }))).toBe(false);
    expect(isPublicMarket(m({ question: undefined }))).toBe(false);
    expect(isPublicMarket(m({ question: base.marketId }))).toBe(false);
  });
  it('V2.1 open market: public', () => {
    expect(isPublicMarket(m({}))).toBe(true);
  });
  it('V2.1 settled market: public', () => {
    expect(isPublicMarket(m({ resolved: true, status: 'RESOLVED' }))).toBe(true);
  });
  it('V2.1 market closed early: public', () => {
    expect(isPublicMarket(m({ status: 'PENDING_RESOLUTION', proof: { tradingCutoff: 3600, closedEarlyAt: 500 } }))).toBe(true);
  });
});

describe('sortPublicMarkets: open markets first, then closed or settled', () => {
  it('puts open markets (soonest close first) before closed and settled ones (latest first)', () => {
    const list = [
      m({ marketId: 'settled-old', resolved: true, status: 'RESOLVED', resolutionTime: 100 }),
      m({ marketId: 'open-late', resolutionTime: 900 }),
      m({ marketId: 'closed', status: 'PENDING_RESOLUTION', resolutionTime: 300 }),
      m({ marketId: 'open-soon', resolutionTime: 200 }),
    ];
    expect(sortPublicMarkets(list).map((x) => x.marketId)).toEqual(['open-soon', 'open-late', 'closed', 'settled-old']);
  });
  it('does not change the input array', () => {
    const list = [m({ marketId: 'b', resolved: true }), m({ marketId: 'a' })];
    sortPublicMarkets(list);
    expect(list[0].marketId).toBe('b');
  });
});

describe('publicMarkets: filter and sort in one step', () => {
  it('drops V1, V2 and untitled rows and orders the rest', () => {
    const out = publicMarkets([
      m({ marketId: 'v1', protocolVersion: 1, proof: undefined }),
      m({ marketId: 'v2', proof: { tradingCutoff: null } }),
      m({ marketId: 'closed', status: 'PENDING_RESOLUTION' }),
      m({ marketId: 'open' }),
    ]);
    expect(out.map((x) => x.marketId)).toEqual(['open', 'closed']);
  });
});

describe('archivedMarketNote: plain note for old market pages and Portfolio groups', () => {
  it('is null for a Probex market', () => {
    expect(archivedMarketNote(m({}))).toBeNull();
  });
  it('V1: says archived and that V1 is paused', () => {
    expect(archivedMarketNote(m({ protocolVersion: 1, proof: undefined }))).toMatch(/archived Probex market.*V1 is paused/i);
  });
  it('V2: says archived, no pause line', () => {
    const note = archivedMarketNote(m({ proof: { tradingCutoff: null } }));
    expect(note).toMatch(/archived Probex market/i);
    expect(note).not.toMatch(/paused/i);
  });
});
