import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// next/font (used by the design tokens module) cannot run under vitest; the class string is irrelevant here.
import { MarketRow } from '@/components/markets/MarketRow';
import type { SerializableMarket } from '@/lib/markets';

const base = {
  marketId: 'BTC-PRICE-24h-1', category: 'CRYPTO', question: 'Will BTC close above $90k?',
  resolutionTime: Math.floor(Date.now() / 1000) + 3600, resolved: false, outcome: 'PENDING', status: 'OPEN',
} as const;
const market = (over: Record<string, unknown>) => ({ ...base, ...over }) as unknown as SerializableMarket;
const html = (m: SerializableMarket) => renderToStaticMarkup(createElement(MarketRow, { market: m, onFollow: () => {}, onFade: () => {} }))
  .replace(/<!-- -->/g, '');
const render = (props: { market: SerializableMarket; v2YesPrice?: number | null; unfunded?: boolean; expanded?: boolean }) =>
  renderToStaticMarkup(createElement(MarketRow, { onFollow: () => {}, onFade: () => {}, onToggle: () => {}, ...props })).replace(/<!-- -->/g, '');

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
    expect(out).toMatch(/title="Follows the AI"[^>]*>Buy NO</);
    expect(out).toMatch(/title="Against the AI"[^>]*>Buy YES</);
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

  it('shows "No Probex forecast" for a mirrored market carrying the old keyword heuristic', () => {
    const out = html(market({
      protocolVersion: 2, followPool: '25000000', fadePool: '0',
      analysis: { prediction: 'YES', probability: 0, confidence: 72, provenance: { model: 'deterministic-live-market-signal' } },
    }));
    expect(out).toContain('No Probex forecast');
    expect(out).not.toContain('AI: YES');
    expect(out).not.toContain('72%');
  });
});

describe('MarketRow: redesigned row cells', () => {
  it('says "No Probex forecast" on the scale when there is no forecast, with no NaN or 0%', () => {
    const out = html(market({ protocolVersion: 2, followPool: '0', fadePool: '0' }));
    expect(out).toContain('No Probex forecast');
    expect(out).not.toMatch(/NaN|>0%/);
    expect(out).not.toMatch(/data-marker="ai"/);
  });

  it('puts market price, AI forecast and X lean on one scale for an X Intent market', () => {
    const out = render({
      market: market({ protocolVersion: 2, followPool: '5000000', fadePool: '0', category: 'POLITICS', analysis: { source: 'x-intent', prediction: 'NO', probability: 22, confidence: 70, xIntent: { xLean: 0.62, rule: 'YES if a Council press release announces new sanctions.' } } }),
      v2YesPrice: 0.5,
    });
    expect(out).toMatch(/data-marker="market"[^>]*left:50%/);
    expect(out).toMatch(/data-marker="ai"[^>]*left:22%/);
    expect(out).toMatch(/data-marker="x"[^>]*left:62%/);
    expect(out).toContain('Gap 28 pts · AI below the price');
  });

  it('keeps the trade panel closed until the row is opened, with a toggle that says so', () => {
    const m = market({ protocolVersion: 2, followPool: '5000000', fadePool: '0', analysis: { prediction: 'YES', probability: 56, confidence: 70 } });
    const closed = render({ market: m, v2YesPrice: 0.9 });
    expect(closed).toMatch(/aria-expanded="false"/);
    expect(closed).toMatch(/<div[^>]*id="trade-[^"]+"[^>]*hidden=""/);
    const open = render({ market: m, v2YesPrice: 0.9, expanded: true });
    expect(open).toMatch(/aria-expanded="true"/);
    expect(open).not.toMatch(/<div[^>]*id="trade-[^"]+"[^>]*hidden=""/);
  });

  it('prices the Buy buttons in cents from the live V2 price', () => {
    const m = market({ protocolVersion: 2, followPool: '5000000', fadePool: '0', analysis: { prediction: 'YES', probability: 56, confidence: 70 } });
    const out = render({ market: m, v2YesPrice: 0.9, expanded: true });
    expect(out).toContain('Buy YES 90¢');
    expect(out).toContain('Buy NO 10¢');
  });

  it('shows the X Intent rule and the AI disclaimer in the trade panel', () => {
    const out = render({
      market: market({ protocolVersion: 2, followPool: '5000000', fadePool: '0', analysis: { source: 'x-intent', prediction: 'NO', probability: 22, confidence: 70, xIntent: { rule: 'YES if a Council press release announces new sanctions.' } } }),
      expanded: true,
    });
    expect(out).toContain('YES if a Council press release announces new sanctions.');
    expect(out).toContain('AI output can be wrong. Not financial advice.');
  });

  it('shows a coarse time to close, not a ticking countdown', () => {
    const out = html(market({ protocolVersion: 2, followPool: '0', fadePool: '0' }));
    expect(out).toMatch(/Closes in (59m|1h)/);
    expect(out).not.toMatch(/\d+s</);
  });

  it('marks an X Intent market with its own chip next to the topic', () => {
    const out = html(market({ protocolVersion: 2, followPool: '0', fadePool: '0', category: 'ECONOMICS', analysis: { source: 'x-intent' } }));
    expect(out).toContain('X Intent');
    expect(out).toContain('economics');
  });

  it('keeps each trade button on one line, with the AI hint as a tooltip', () => {
    const out = html(market({ protocolVersion: 1, followPool: '30000000', fadePool: '70000000', analysis: { prediction: 'NO', probability: 30, confidence: 70 } }));
    expect(out).not.toMatch(/<span[^>]*>(Follows|Against) the AI<\/span>/);
    expect(out).toMatch(/title="Follows the AI"/);
  });

  it('shows the live V2 price when the reserves are known', () => {
    const v2 = market({ protocolVersion: 2, followPool: '25000000', fadePool: '0', analysis: { prediction: 'YES', probability: 60, confidence: 60 } });
    const out = render({ market: v2, v2YesPrice: 0.52 });
    const cell = out.match(/data-cell="price"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? '';
    expect(cell).toContain('YES 52¢ · NO 48¢');
    expect(cell).toContain('Market price');
  });

  it('clamps the title to two lines and wraps long words', () => {
    const long = 'Will a deliberately-unbroken-hyphenated-token-that-goes-on-and-on-without-any-spaces-at-all resolve YES?';
    const out = html(market({ protocolVersion: 2, followPool: '0', fadePool: '0', question: long }));
    const title = out.match(/<a[^>]*data-cell="title"[^>]*>/)?.[0] ?? '';
    expect(title).toContain('line-clamp-2');
    expect(title).toContain('break-words');
  });
});

describe('market sort labels', () => {
  it('labels every sort key', async () => {
    const { MARKET_SORT_LABELS } = await import('@/lib/market-sort');
    const keys = ['closingSoon', 'liquidity', 'active', 'newest', 'confidence', 'disagreement', 'imbalance'] as const;
    for (const k of keys) expect(MARKET_SORT_LABELS[k]).toBeTruthy();
    expect(MARKET_SORT_LABELS).toEqual({
      closingSoon: 'Closing soon', liquidity: 'Liquidity', active: 'Most active', newest: 'New',
      confidence: 'AI confidence', disagreement: 'Biggest AI gap', imbalance: 'Imbalance',
    });
  });
});

describe('MarketRow: a V2 market with no seed', () => {
  it('says it is not open and hides the buy buttons, and shows them again once funded', () => {
    const v2 = market({ protocolVersion: 2, followPool: '0', fadePool: '0', analysis: null });
    const out = render({ market: v2, v2YesPrice: null, unfunded: true, expanded: true });
    expect(out).toContain('Not open for trading yet');
    expect(out).toContain('No price yet');
    expect(out).toMatch(/class="hidden"><button[^>]*>Buy YES/);
    expect(render({ market: v2, v2YesPrice: 0.5, unfunded: false, expanded: true })).not.toMatch(/Not open for trading yet|class="hidden"/);
  });
});
