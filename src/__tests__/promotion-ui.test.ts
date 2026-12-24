import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

import { OddsGapBadge, venueLabel } from '@/components/markets/OddsGapBadge';
import { PromotionCard } from '@/app/probex-console-internal/creation/PromotionCard';
import PromotionReview from '@/app/probex-console-internal/creation/PromotionReview';
import { candidateFromMarket } from '@/lib/markets/promotion-queue';
import type { ArcSignalLiveMarket } from '@/lib/markets/liveMarketTypes';

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el).replace(/<!-- -->/g, '');

describe('OddsGapBadge', () => {
  const venues = [{ source: 'polymarket' as const, price: 0.41 }, { source: 'kalshi' as const, price: 0.55 }];

  it('shows the gap in points and each venue YES price, labeled', () => {
    const out = html(createElement(OddsGapBadge, { venues }));
    expect(out).toContain('Odds gap 14 pts');
    expect(out).toContain('Polymarket 41%');
    expect(out).toContain('Kalshi 55%');
    expect(out).toContain('YES price');
  });

  it('marks an unconfirmed auto-match as a possible match', () => {
    expect(html(createElement(OddsGapBadge, { venues, possibleMatch: true }))).toContain('possible match');
  });

  it('renders nothing with fewer than two venues', () => {
    expect(html(createElement(OddsGapBadge, { venues: venues.slice(0, 1) }))).toBe('');
  });

  it('names venues', () => {
    expect(venueLabel('manifold')).toBe('Manifold');
  });
});

describe('PromotionCard (owner review)', () => {
  const NOW = Date.parse('2026-11-24T12:00:00Z');
  const base: ArcSignalLiveMarket = {
    id: 'kalshi:KX-1', source: 'kalshi', category: 'politics', title: 'Q', question: 'Will Kaja Kallas be the next NATO SG?', outcomes: ['YES', 'NO'],
    marketProbability: 0.155, volume: 5000, liquidity: 2000, endDate: new Date(NOW + 30 * 86_400_000).toISOString(),
    resolutionSource: 'North Atlantic Treaty Organization https://www.nato.int/', sourceUrl: 'https://kalshi.com/markets/kx', externalMarketId: 'KX-1',
    oddsGapPoints: 25.5, otherVenues: [{ source: 'polymarket', price: 0.41, url: 'https://polymarket.com/event/x', liveMarketId: 'polymarket:1' }],
  };
  const review = (candidate: ReturnType<typeof candidateFromMarket>) =>
    html(createElement(PromotionReview, { base: '/console', network: 'testnet', candidates: [candidate as never] }));
  const props = (over: Partial<ArcSignalLiveMarket> = {}) => ({
    candidate: candidateFromMarket({ ...base, ...over }, NOW), confirmMatch: false, onConfirmMatch: () => {},
  });

  it('shows the question, venue link, odds gap (possible match until confirmed), checks, close time and resolution source', () => {
    const out = html(createElement(PromotionCard, props()));
    expect(out).toContain('Will Kaja Kallas be the next NATO SG?');
    expect(out).toContain('https://kalshi.com/markets/kx');
    expect(out).toContain('Odds gap 25.5 pts');
    expect(out).toContain('possible match');
    expect(out).toContain('Same question on the other venues?');
    expect(out).toContain('North Atlantic Treaty Organization');
    expect(review(props().candidate)).toMatch(/Approve/);
  });

  it('disables Approve for a blocked candidate and shows why', () => {
    const out = review(props({ resolutionSource: undefined }).candidate);
    expect(out).toContain('The venue reports no resolution source');
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>Approve/);
  });

  it('offers Retry for a failed candidate', () => {
    const out = review({ ...props().candidate, status: 'failed', lastError: 'createMarket reverted' } as never);
    expect(out).toContain('createMarket reverted');
    expect(out).toContain('Retry');
  });
});

describe('final review I4: the operator sees what they confirm', () => {
  const NOW = Date.parse('2026-11-24T12:00:00Z');
  const card = (c: ReturnType<typeof candidateFromMarket>) =>
    html(createElement(PromotionCard, { candidate: c, confirmMatch: false, onConfirmMatch: () => {} }));

  it('shows each other venue question and link next to the confirmation', () => {
    const out = card(candidateFromMarket({
      id: 'kalshi:KX-1', source: 'kalshi', category: 'politics', title: 'Q', question: 'Will Kaja Kallas be the next NATO SG?', outcomes: ['YES', 'NO'],
      marketProbability: 0.155, volume: 5000, liquidity: 2000, endDate: new Date(NOW + 30 * 86_400_000).toISOString(),
      resolutionSource: 'NATO https://www.nato.int/', sourceUrl: 'https://kalshi.com/markets/kx', externalMarketId: 'KX-1', oddsGapPoints: 25.5,
      otherVenues: [{ source: 'polymarket', price: 0.41, url: 'https://polymarket.com/event/kallas', liveMarketId: 'polymarket:1', question: 'Kaja Kallas next NATO Secretary General?' }],
    }, NOW));
    expect(out).toContain('Kaja Kallas next NATO Secretary General?');
    expect(out).toContain('https://polymarket.com/event/kallas');
  });

  it('never renders a non-https link', () => {
    const out = card(candidateFromMarket({
      id: 'manifold:1', source: 'manifold', category: 'politics', title: 'Q', question: 'Q?', outcomes: ['YES', 'NO'], marketProbability: 0.4,
      endDate: new Date(NOW + 30 * 86_400_000).toISOString(), resolutionSource: 'x', sourceUrl: 'javascript:alert(1)',
    }, NOW));
    expect(out).not.toContain('href="javascript:');
  });
});
