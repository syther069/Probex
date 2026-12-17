import { describe, expect, it } from 'vitest';
import {
  availableCategories,
  liveMarketCategory,
  marketTopic,
  probexMarketCategory,
  type MarketCategoryKey,
} from '@/lib/market-categories';

describe('probexMarketCategory', () => {
  it('puts X Intent markets in their own category whatever their topic', () => {
    expect(probexMarketCategory({ category: 'ECONOMICS', analysis: { source: 'x-intent' } })).toBe('x-intents');
  });

  it('files markets mirrored from Polymarket under their topic (there is no Polymarket category)', () => {
    expect(probexMarketCategory({ category: 'POLITICS', analysis: { source: 'polymarket' } })).toBe('politics');
  });

  it('files other markets under their topic', () => {
    expect(probexMarketCategory({ category: 'CRYPTO', analysis: undefined })).toBe('crypto');
    expect(probexMarketCategory({ category: 'POLITICS', analysis: { source: 'kalshi' } })).toBe('politics');
  });

  it('files football markets under Sports (there is no Football or World Cup category)', () => {
    expect(probexMarketCategory({ category: 'FOOTBALL', analysis: undefined })).toBe('sports');
  });
});

describe('marketTopic', () => {
  it('files any market by its topic, X Intents included', () => {
    expect(marketTopic('ECONOMICS')).toBe('economics');
    expect(marketTopic('FOOTBALL')).toBe('sports');
  });
});

describe('liveMarketCategory', () => {
  it('leaves Polymarket markets out of the markets page', () => {
    expect(liveMarketCategory({ source: 'polymarket', category: 'politics' })).toBeNull();
  });

  it('files Kalshi and Manifold markets under their topic', () => {
    expect(liveMarketCategory({ source: 'kalshi', category: 'economics' })).toBe('economics');
    expect(liveMarketCategory({ source: 'manifold', category: 'technology' })).toBe('technology');
  });
});

describe('availableCategories', () => {
  const keys = (list: { key: MarketCategoryKey }[]) => list.map((c) => c.key);

  it('lists All, then X Intents, then only the categories that have markets', () => {
    expect(keys(availableCategories(['economics', 'x-intents', 'x-intents'], 'all'))).toEqual([
      'all', 'x-intents', 'economics',
    ]);
  });

  it('hides empty categories such as Sports and Culture', () => {
    const list = keys(availableCategories(['crypto'], 'all'));
    expect(list).not.toContain('sports');
    expect(list).not.toContain('culture');
    expect(list).not.toContain('x-intents');
  });

  it('keeps the selected category visible even when it has no markets', () => {
    expect(keys(availableCategories([], 'politics'))).toEqual(['all', 'politics']);
  });

  it('labels the categories in plain words', () => {
    expect(availableCategories(['x-intents'], 'all').map((c) => c.label)).toEqual(['All', 'X Intents']);
    expect(availableCategories(['x-intents'], 'all').map((c) => c.label)).not.toContain('Polymarket');
  });
});
