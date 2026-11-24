import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// next/font (used by the design tokens module) cannot run under vitest; the class string is irrelevant here.
vi.mock('@/components/layout/TradingDesign', () => ({ tradingDesign: '' }));
import { MarketRow } from '@/components/markets/MarketRow';
import type { SerializableMarket } from '@/lib/markets';

const base = {
  marketId: 'BTC-PRICE-24h-1', category: 'CRYPTO', question: 'Will BTC close above $90k?',
  resolutionTime: Math.floor(Date.now() / 1000) + 3600, resolved: false, outcome: 'PENDING', status: 'OPEN',
} as const;
const market = (over: Record<string, unknown>) => ({ ...base, ...over }) as unknown as SerializableMarket;
const html = (m: SerializableMarket) => renderToStaticMarkup(createElement(MarketRow, { market: m, onFollow: () => {}, onFade: () => {} }))
  .replace(/<!-- -->/g, '');

describe('MarketRow: YES/NO first, numbers labeled by kind', () => {
  // AI picks NO; 30 USDC follow (backs NO), 70 USDC fade (backs YES). Pools are raw 6-decimal strings, as serializeMarket emits.
  const v1AiNo = market({ protocolVersion: 1, followPool: '30000000', fadePool: '70000000', analysis: { prediction: 'NO', probability: 30, confidence: 70 } });

  it('shows the AI pick as YES/NO, never "AI FOLLOW" / "AI FADE"', () => {
    const out = html(v1AiNo);
    expect(out).toContain('AI: NO');
    expect(out).not.toMatch(/AI (FOLLOW|FADE)/);
  });

  it('shows the AI forecast as a YES probability, separately labeled', () => {
    expect(html(v1AiNo)).toContain('AI forecast 30% YES');
  });

  it('labels V1 numbers as pool share, mapped to YES/NO sides (AI NO: the fade pool backs YES)', () => {
    const out = html(v1AiNo);
    expect(out).toContain('Pool share');
    expect(out).toContain('YES side 70% · NO side 30%');
  });

  it('offers Buy YES / Buy NO with the follows/against-the-AI hint', () => {
    const out = html(v1AiNo);
    expect(out).toContain('Buy YES');
    expect(out).toContain('Buy NO');
    expect(out).toMatch(/Buy NO[\s\S]{0,200}Follows the AI/);
    expect(out).toMatch(/Buy YES[\s\S]{0,200}Against the AI/);
  });

  it('never shows a V2 market as 50/50 from equal liability pools', () => {
    const out = html(market({ protocolVersion: 2, followPool: '25000000', fadePool: '0', analysis: { prediction: 'YES', probability: 60, confidence: 60 } }));
    expect(out).not.toMatch(/50%/);
    expect(out).toContain('Price on the market page');
  });

  it('shows the pool total in USDC from raw 6-decimal pools, not 1,000,000x', () => {
    const out = html(v1AiNo);
    expect(out).toMatch(/100\.00/);
    expect(out).not.toContain('100,000,000');
  });

  it('names the winning token for a settled market, mapped through the AI pick', () => {
    const out = html(market({ protocolVersion: 1, followPool: '30000000', fadePool: '70000000', resolved: true, status: 'RESOLVED', outcome: 'FOLLOW', analysis: { prediction: 'NO', probability: 30, confidence: 70 } }));
    expect(out).toContain('NO won');
  });

  it('names no winner for a resolved market without a recorded result', () => {
    const out = html(market({ protocolVersion: 2, followPool: '25000000', fadePool: '0', resolved: true, status: 'RESOLVED', outcome: 'PENDING', analysis: { prediction: 'NO', probability: 30, confidence: 70 } }));
    expect(out).not.toMatch(/(YES|NO) won/);
  });

  it('labels an empty V1 row as pool share, not market price', () => {
    const out = html(market({ protocolVersion: 1, followPool: '0', fadePool: '0', analysis: { prediction: 'NO', probability: 30, confidence: 70 } }));
    expect(out).toContain('Pool share');
    expect(out).toContain('No stakes yet');
    expect(out).not.toContain('Market price');
  });

  it('shows "No ArcSignal forecast" for a mirrored market carrying the old keyword heuristic', () => {
    const out = html(market({
      protocolVersion: 2, followPool: '25000000', fadePool: '0',
      analysis: { prediction: 'YES', probability: 0, confidence: 72, provenance: { model: 'deterministic-live-market-signal' } },
    }));
    expect(out).toContain('No ArcSignal forecast');
    expect(out).not.toContain('AI: YES');
    expect(out).not.toContain('72%');
  });
});
