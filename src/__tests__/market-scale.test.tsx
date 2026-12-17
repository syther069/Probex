import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { closesInLabel, gapNote, trackRecordText } from '@/lib/market-scale';
import { MarketScale } from '@/components/markets/MarketScale';

const html = (props: Parameters<typeof MarketScale>[0]) => renderToStaticMarkup(createElement(MarketScale, props)).replace(/<!-- -->/g, '');
/** Visible text, tags removed (cells render as separate spans). */
const text = (props: Parameters<typeof MarketScale>[0]) => html(props).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('gapNote', () => {
  it('names the gap in points and which way the AI leans against the price', () => {
    expect(gapNote(0.56, 0.9, 'price')).toBe('Gap 34 pts · AI below the price');
    expect(gapNote(0.52, 0.5, 'price')).toBe('Gap 2 pts · AI above the price');
  });
  it('says the AI agrees when the gap rounds to zero', () => {
    expect(gapNote(0.5, 0.502, 'price')).toBe('AI agrees with the price');
  });
  it('compares a V1 market with its pool share, never calling it a price', () => {
    expect(gapNote(0.3, 0.7, 'pool')).toBe('Gap 40 pts · AI below the pool share');
  });
  it('has nothing to say without both numbers', () => {
    expect(gapNote(null, 0.5, 'price')).toBeNull();
    expect(gapNote(0.5, null, 'price')).toBeNull();
  });
});

describe('closesInLabel', () => {
  it('rounds to the two largest units, without ticking seconds', () => {
    expect(closesInLabel(9 * 3600 + 57 * 60 + 12)).toBe('Closes in 9h 57m');
    expect(closesInLabel(36 * 86400 + 5 * 3600)).toBe('Closes in 36d 5h');
    expect(closesInLabel(12 * 60 + 40)).toBe('Closes in 12m');
    expect(closesInLabel(30)).toBe('Closes in under a minute');
    expect(closesInLabel(0)).toBe('Closed');
  });
});

describe('trackRecordText', () => {
  it('shows only the count until 20 markets have settled', () => {
    expect(trackRecordText({ accuracyPercent: 100, sampleSize: 3 })).toEqual({ value: '3', note: 'settled so far. A hit rate shows once 20 have settled.' });
    expect(trackRecordText({ accuracyPercent: null, sampleSize: 0 })).toEqual({ value: '0', note: 'settled so far. A hit rate shows once 20 have settled.' });
  });
  it('shows the hit rate once there is a sample', () => {
    expect(trackRecordText({ accuracyPercent: 72.4, sampleSize: 25 })).toEqual({ value: '72%', note: 'of 25 settled markets called right.' });
  });
});

describe('MarketScale', () => {
  it('prints every number beside the scale, labeled by kind', () => {
    const out = text({ price: 0.9, priceKind: 'price', ai: 0.56, xLean: 0.62 });
    expect(out).toContain('Market 90%');
    expect(out).toContain('AI 56%');
    expect(out).toContain('X 62%');
    expect(out).toContain('Gap 34 pts · AI below the price');
  });
  it('places a marker for each number', () => {
    const out = html({ price: 0.9, priceKind: 'price', ai: 0.56, xLean: 0.62 });
    expect(out).toMatch(/data-marker="market"[^>]*left:90%/);
    expect(out).toMatch(/data-marker="ai"[^>]*left:56%/);
    expect(out).toMatch(/data-marker="x"[^>]*left:62%/);
  });
  it('labels a V1 number as pool share', () => {
    const out = text({ price: 0.7, priceKind: 'pool', ai: 0.3, xLean: null });
    expect(out).toContain('Pool 70%');
    expect(out).not.toContain('Market 70%');
  });
  it('shows a dash, never 50%, while the price is unknown', () => {
    expect(text({ price: null, priceKind: 'price', ai: 0.6, xLean: null })).toContain('Market —');
    const out = html({ price: null, priceKind: 'price', ai: 0.6, xLean: null });
    expect(out).not.toMatch(/data-marker="market"/);
    expect(out).not.toContain('50%');
  });
  it('says so when there is no Probex forecast', () => {
    const out = html({ price: 0.4, priceKind: 'price', ai: null, xLean: null });
    expect(out).toContain('No Probex forecast');
    expect(out).not.toMatch(/data-marker="ai"/);
  });
  it('uses the gold AI token for the AI marker and the info token for X', () => {
    const out = html({ price: 0.9, priceKind: 'price', ai: 0.56, xLean: 0.62 });
    expect(out).toMatch(/data-marker="ai"[^>]*class="[^"]*bg-ai/);
    expect(out).toMatch(/data-marker="x"[^>]*class="[^"]*bg-info/);
  });
});
