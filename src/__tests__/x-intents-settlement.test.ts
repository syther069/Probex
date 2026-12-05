import { describe, expect, it } from 'vitest';
import { decideXIntentProposal, isXIntentAnalysis, xIntentKind } from '@/lib/v2-settlement-keeper';

const intent = (xIntent: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ source: 'x-intent', xIntent: { id: 'xi-1', rule: 'r', ifUnclear: 'NO', sourceUrl: 'https://example.org', ...xIntent }, ...extra });

describe('isXIntentAnalysis / xIntentKind', () => {
  it('recognises published X Intent markets only', () => {
    expect(isXIntentAnalysis(intent({ kind: 'event', sourceName: 'SEC EDGAR' }))).toBe(true);
    expect(isXIntentAnalysis(JSON.stringify({ source: 'kalshi' }))).toBe(false);
    expect(isXIntentAnalysis(JSON.stringify({ oracle: { provider: 'coingecko', symbol: 'BTC' } }))).toBe(false);
    expect(isXIntentAnalysis('not json')).toBe(false);
    expect(isXIntentAnalysis('null')).toBe(false);
  });

  it('reads the kind, or null when it is missing or unknown', () => {
    expect(xIntentKind(intent({ kind: 'price' }))).toBe('price');
    expect(xIntentKind(intent({ kind: 'event' }))).toBe('event');
    expect(xIntentKind(intent({ kind: 'word_watch' }))).toBe('word_watch');
    expect(xIntentKind(intent({ kind: 'weather' }))).toBeNull();
    expect(xIntentKind(intent({}))).toBeNull();
    expect(xIntentKind(JSON.stringify({ source: 'x-intent' }))).toBeNull();
    expect(xIntentKind(JSON.stringify({ source: 'polymarket', xIntent: { kind: 'event' } }))).toBeNull();
    expect(xIntentKind('not json')).toBeNull();
  });
});

describe('decideXIntentProposal', () => {
  it('is null for markets that are not X Intents (the normal paths apply)', () => {
    expect(decideXIntentProposal(JSON.stringify({ oracle: { provider: 'coingecko', symbol: 'BTC' } }))).toBeNull();
    expect(decideXIntentProposal(JSON.stringify({ source: 'kalshi' }))).toBeNull();
  });

  it('sends event and word_watch intents to manual review, naming the source', () => {
    expect(decideXIntentProposal(intent({ kind: 'event', sourceName: 'Federal Reserve' }))).toEqual({
      action: 'manual-review', reason: 'X Intent event: the operator proposes from Federal Reserve',
    });
    expect(decideXIntentProposal(intent({ kind: 'word_watch', sourceName: 'White House transcript', watchWord: 'tariff' }))).toEqual({
      action: 'manual-review', reason: 'X Intent event: the operator proposes from White House transcript',
    });
  });

  it('keeps price intents on the crypto path', () => {
    expect(decideXIntentProposal(intent({ kind: 'price', sourceName: 'CoinGecko' }, { oracle: { provider: 'coingecko', symbol: 'BTC' } }))).toBeNull();
  });

  it('fails closed: an unknown or missing kind, or a missing source name, still goes to manual review', () => {
    expect(decideXIntentProposal(intent({ kind: 'weather', sourceName: 'NOAA' }))).toEqual({
      action: 'manual-review', reason: 'X Intent event: the operator proposes from NOAA',
    });
    expect(decideXIntentProposal(JSON.stringify({ source: 'x-intent' }))).toEqual({
      action: 'manual-review', reason: 'X Intent event: the operator proposes from the named source',
    });
  });
});
