import { describe, expect, it } from 'vitest';
import { attachVenueGroups, matchAcrossVenues, normalizeQuestion, oddsGap, questionSimilarity } from '@/lib/markets/venue-match';
import type { ArcSignalLiveMarket } from '@/lib/markets/liveMarketTypes';

const m = (over: Partial<ArcSignalLiveMarket> & Pick<ArcSignalLiveMarket, 'id' | 'source' | 'question' | 'marketProbability'>): ArcSignalLiveMarket => ({
  category: 'politics', title: over.question, outcomes: ['YES', 'NO'], sourceUrl: `https://${over.source}.example/${over.id}`,
  endDate: '2026-12-31T00:00:00Z', ...over,
});

describe('normalizeQuestion / questionSimilarity', () => {
  it('drops filler words and punctuation, and writes numbers one way', () => {
    expect(normalizeQuestion('Will Bitcoin hit $100k by 2026?')).toEqual(['bitcoin', 'hit', '100000', '2026']);
    expect(normalizeQuestion('Will BTC reach $100,000 in 2026?')).toContain('100000');
  });

  it('scores the same question phrased differently as similar', () => {
    expect(questionSimilarity(
      'Will Kaja Kallas be the next Secretary General of NATO?',
      'Kaja Kallas next NATO Secretary General?',
    )).toBeGreaterThanOrEqual(0.6);
  });

  it('never matches questions whose numbers or years differ', () => {
    expect(questionSimilarity('Will the Fed cut rates in 2026?', 'Will the Fed cut rates in 2027?')).toBe(0);
    expect(questionSimilarity('Will CPI exceed 3% in December?', 'Will CPI exceed 4% in December?')).toBe(0);
  });
});

describe('matchAcrossVenues', () => {
  const poly = m({ id: 'polymarket:1', source: 'polymarket', question: 'Will Kaja Kallas be the next Secretary General of NATO?', marketProbability: 0.41 });
  const kalshi = m({ id: 'kalshi:KXNEXTNATOSECGEN-99-KKAL', source: 'kalshi', question: 'Will Kaja Kallas be the next Secretary General of NATO?', marketProbability: 0.155, endDate: '2027-01-05T00:00:00Z' });
  const manifold = m({ id: 'manifold:9', source: 'manifold', question: 'Kaja Kallas next NATO Secretary General?', marketProbability: 0.3 });
  const otherPerson = m({ id: 'kalshi:KXNEXTNATOSECGEN-99-BWAL', source: 'kalshi', question: 'Will Ben Wallace be the next Secretary General of NATO?', marketProbability: 0.015 });

  it('groups the same question across venues and computes the gap in points', () => {
    const groups = matchAcrossVenues([poly, kalshi, manifold, otherPerson]);
    expect(groups).toHaveLength(1);
    expect(groups[0].members.map((x) => x.source).sort()).toEqual(['kalshi', 'manifold', 'polymarket']);
    expect(groups[0].gapPoints).toBeCloseTo(25.5, 1);
  });

  it('keeps at most one market per venue in a group', () => {
    const groups = matchAcrossVenues([poly, kalshi, m({ ...kalshi, id: 'kalshi:dup' })]);
    expect(groups[0].members.filter((x) => x.source === 'kalshi')).toHaveLength(1);
  });

  it('does not match across categories or close dates more than 14 days apart', () => {
    expect(matchAcrossVenues([poly, m({ ...kalshi, category: 'economics' })])).toHaveLength(0);
    expect(matchAcrossVenues([poly, m({ ...kalshi, endDate: '2027-03-01T00:00:00Z' })])).toHaveLength(0);
  });

  it('matches when one side has no close date', () => {
    expect(matchAcrossVenues([poly, m({ ...kalshi, endDate: undefined })])).toHaveLength(1);
  });

  it('never matches two markets from the same venue', () => {
    expect(matchAcrossVenues([kalshi, m({ ...kalshi, id: 'kalshi:other' })])).toHaveLength(0);
  });
});

describe('oddsGap and attachVenueGroups', () => {
  const a = m({ id: 'polymarket:1', source: 'polymarket', question: 'Will X win the 2028 election?', marketProbability: 0.41 });
  const b = m({ id: 'kalshi:X', source: 'kalshi', question: 'Will X win the 2028 election?', marketProbability: 0.55 });

  it('names the high and low venue', () => {
    const [group] = matchAcrossVenues([a, b]);
    expect(oddsGap(group)).toEqual({ gapPoints: 14, high: { source: 'kalshi', price: 0.55 }, low: { source: 'polymarket', price: 0.41 } });
  });

  it('attaches the group id and the other venues (not itself) to each market', () => {
    const out = attachVenueGroups([a, b], matchAcrossVenues([a, b]));
    expect(out[0].venueGroupId).toBe(out[1].venueGroupId);
    expect(out[0].otherVenues).toEqual([{ source: 'kalshi', price: 0.55, url: b.sourceUrl, liveMarketId: 'kalshi:X', question: b.question }]);
    expect(out[0].oddsGapPoints).toBe(14);
  });

  it('leaves unmatched markets unchanged', () => {
    const lone = m({ id: 'manifold:z', source: 'manifold', question: 'Something else entirely?', marketProbability: 0.5 });
    expect(attachVenueGroups([lone], [])[0].venueGroupId).toBeUndefined();
  });
});

describe('final review I4: no false matches', () => {
  it('different candidates in the same race do not match', () => {
    expect(questionSimilarity('Will Vance win the 2028 election?', 'Will Newsom win the 2028 election?')).toBeLessThan(0.67);
    const a = m({ id: 'polymarket:v', source: 'polymarket', question: 'Will Vance win the 2028 election?', marketProbability: 0.3 });
    const b = m({ id: 'kalshi:n', source: 'kalshi', question: 'Will Newsom win the 2028 election?', marketProbability: 0.2 });
    expect(matchAcrossVenues([a, b])).toHaveLength(0);
  });

  it('a negated question never matches the plain one', () => {
    expect(questionSimilarity('Will the Fed cut rates in December?', 'Will the Fed not cut rates in December?')).toBe(0);
  });

  it('grouping is not transitive: every member must match every other', () => {
    const list = [
      m({ id: 'polymarket:a', source: 'polymarket', question: 'Will the Senate pass the AI safety bill this year?', marketProbability: 0.3 }),
      m({ id: 'kalshi:b', source: 'kalshi', question: 'Will the Senate pass the AI safety bill?', marketProbability: 0.4 }),
      m({ id: 'manifold:c', source: 'manifold', question: 'Will the Senate pass the AI bill?', marketProbability: 0.5 }),
    ];
    const q = (id: string) => list.find((x) => x.id === id)!.question;
    for (const g of matchAcrossVenues(list)) {
      for (const x of g.members) for (const y of g.members) {
        if (x !== y) expect(questionSimilarity(q(x.liveMarketId), q(y.liveMarketId))).toBeGreaterThanOrEqual(0.67);
      }
    }
    expect(matchAcrossVenues(list).flatMap((g) => g.members)).toHaveLength(2);
  });
});
