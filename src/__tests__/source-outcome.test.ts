import { describe, expect, it } from 'vitest';
import { inferKalshiOutcome, inferManifoldOutcome, inferPolymarketOutcome } from '@/lib/markets/source-outcome';
import kalshiSettled from './fixtures/providers/kalshi-market-settled.json';
import kalshiEvents from './fixtures/providers/kalshi-events.json';
import polymarketClosed from './fixtures/providers/polymarket-market-closed.json';
import polymarketOpen from './fixtures/providers/polymarket-markets.json';
import manifoldResolved from './fixtures/providers/manifold-market-resolved.json';
import manifoldOpen from './fixtures/providers/manifold-search.json';

const outcome = (state: ReturnType<typeof inferKalshiOutcome>) => (state.status === 'resolved' ? state.outcome : state.status);

describe('source outcome parsers on recorded responses', () => {
  it('Kalshi: a finalized market with result "no" resolves NO (GET /markets/{ticker} wraps it in { market })', () => {
    expect(outcome(inferKalshiOutcome(kalshiSettled as never))).toBe('NO');
  });

  it('Kalshi: an open market (status active, empty result) is pending', () => {
    const open = (kalshiEvents as { events: { markets: Record<string, unknown>[] }[] }).events[0].markets[0];
    expect(outcome(inferKalshiOutcome({ market: open }))).toBe('pending');
  });

  it('Kalshi: determined with a result resolves; a terminal market without one is ambiguous; void is UNDETERMINED', () => {
    expect(outcome(inferKalshiOutcome({ market: { status: 'determined', result: 'yes' } }))).toBe('YES');
    expect(outcome(inferKalshiOutcome({ market: { status: 'finalized', result: '' } }))).toBe('ambiguous');
    expect(outcome(inferKalshiOutcome({ market: { status: 'finalized', result: 'void' } }))).toBe('UNDETERMINED');
  });

  it('Kalshi: a closed market whose result is not yet determined stays pending', () => {
    expect(outcome(inferKalshiOutcome({ market: { status: 'closed', result: 'yes' } }))).toBe('pending');
  });

  it('Polymarket: the closed 2024 election market resolves YES; an open market is pending', () => {
    expect(outcome(inferPolymarketOutcome(polymarketClosed as never))).toBe('YES');
    expect(outcome(inferPolymarketOutcome((polymarketOpen as Record<string, unknown>[])[0]))).toBe('pending');
  });

  it('Polymarket: closed but not yet resolved by UMA stays pending, even at an extreme price (review C1)', () => {
    const base = { closed: true, outcomes: '["Yes","No"]', outcomePrices: '["0.995","0.005"]' };
    expect(outcome(inferPolymarketOutcome({ ...base, umaResolutionStatus: 'proposed' }))).toBe('pending');
    expect(outcome(inferPolymarketOutcome({ ...base, umaResolutionStatus: 'disputed' }))).toBe('pending');
    expect(outcome(inferPolymarketOutcome(base))).toBe('pending');
    expect(outcome(inferPolymarketOutcome({ ...base, umaResolutionStatus: 'resolved' }))).toBe('YES');
  });

  it('Polymarket: resolved by UMA with no clear winner is ambiguous (operator review, never an automatic void)', () => {
    expect(outcome(inferPolymarketOutcome({ closed: true, umaResolutionStatus: 'resolved', outcomes: '["Yes","No"]', outcomePrices: '["0.6","0.4"]' }))).toBe('ambiguous');
  });

  it('Manifold: a resolved NO market resolves NO; an open market is pending', () => {
    expect(outcome(inferManifoldOutcome(manifoldResolved as never))).toBe('NO');
    expect(outcome(inferManifoldOutcome((manifoldOpen as Record<string, unknown>[])[0]))).toBe('pending');
  });
});
