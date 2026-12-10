import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/components/layout/TradingDesign', () => ({ tradingDesign: '' }));
import LandingView from '@/components/landing/LandingView';
import type { SerializableMarket } from '@/lib/markets';

const market = (over: Record<string, unknown>) => ({
  marketId: 'm-1', protocolVersion: 2, category: 'ECONOMICS', question: 'Will the Fed cut rates in December?',
  resolutionTime: Math.floor(Date.now() / 1000) + 86_400, resolved: false, outcome: 'PENDING', status: 'OPEN',
  followPool: '0', fadePool: '0',
  analysis: { prediction: 'YES', probability: 64, confidence: 70, agreement: { agree: 3, total: 4, family: null } },
  ...over,
}) as unknown as SerializableMarket;

const render = (markets: SerializableMarket[]) => renderToStaticMarkup(<LandingView markets={markets} />).replace(/<!-- -->/g, '');

describe('Landing page', () => {
  const html = render([market({}), market({ marketId: 'm-2', question: 'Will BTC close above $100k?' })]);

  it('says it is built on Arc and keeps the Arc and xAI disclaimers', () => {
    expect(html).toContain('Built on Arc');
    expect(html).toContain('It is not made or endorsed by Circle or Arc.');
    expect(html).toContain('AI forecasts are generated with xAI&#x27;s Grok and can be wrong. Not financial advice.');
  });

  it('links to markets and docs', () => {
    expect(html).toContain('href="/markets"');
    expect(html).toContain('href="/docs"');
  });

  it('shows a real market in the hero with its AI forecast in gold', () => {
    expect(html).toContain('Will the Fed cut rates in December?');
    expect(html).toMatch(/text-ai[^"]*"[^>]*>[\s\S]*?64%/);
    expect(html).toContain('href="/market/m-1"');
  });

  it('uses no stock imagery', () => {
    expect(html).not.toMatch(/<img[^>]*src="[^"]*stock/i);
  });

  it('still works with no markets in the index', () => {
    const empty = render([]);
    expect(empty).toContain('Built on Arc');
    expect(empty).not.toContain('NaN');
    expect(empty).toContain('href="/markets"');
  });
});
