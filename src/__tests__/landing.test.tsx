import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import LandingView from '@/components/landing/LandingView';
import LandingHeader, { LANDING_SECTIONS } from '@/components/layout/LandingHeader';
import type { SerializableMarket } from '@/lib/markets';

vi.mock('next/navigation', () => ({ usePathname: () => '/' }));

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

  it('keeps the header focused on page sections with a single app entry', () => {
    const header = renderToStaticMarkup(<LandingHeader />);
    for (const { id } of LANDING_SECTIONS) {
      expect(header).toContain('href="#' + id + '"');
      expect(html).toContain('id="' + id + '"');
    }
    expect(header.match(/href="\/markets"/g)).toHaveLength(1);
    expect(header).toContain('Switch to light mode');
    expect(header).not.toMatch(/Sign in|More|wallet|portfolio|USDC|aria-haspopup/i);
  });

  it('starts with one visible example and leaves playback to the visitor', () => {
    expect(html).toContain('Play examples');
    expect(html).not.toContain('Pause examples');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  });

  it('shows the actual dispute window and only links a well-formed contract address', () => {
    const marketAddress = '0x' + '1'.repeat(40);
    const real = render([market({ proof: { marketAddress, liveness: 7200 } })]);
    expect(real).toContain('/address/' + marketAddress);
    expect(real).toContain('<code>' + marketAddress + '</code>');
    expect(real).toContain('2 h');
    expect(render([market({ proof: { marketAddress: 'bad' } })])).not.toContain('/address/');
  });

  it('says it is built on Arc and keeps the Arc and xAI disclaimers', () => {
    expect(html).toContain('Built on Arc');
    expect(html).toContain('It is not made or endorsed by Circle or Arc.');
    expect(html).toContain('Some AI forecasts and Ask Grok answers use xAI&#x27;s Grok. AI output can be wrong. Not financial advice.');
    expect(html).not.toContain('built with xAI');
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
    expect(empty).toContain('Pricing example');
    expect(empty).not.toContain('Live market');
  });

  it('never calls resolved, closed, or past-cutoff markets live', () => {
    const unavailable = render([
      market({ resolved: true }), market({ status: 'CLOSED' }),
      market({ proof: { closedEarlyAt: 1 } }), market({ proof: { tradingCutoff: 90_000 } }),
      market({ resolutionTime: 1 }),
    ]);
    expect(unavailable).not.toContain('href="/market/m-1"');
    expect(unavailable).toContain('Practice only');
  });

  it('keeps a market without a forecast visible without inventing a prediction', () => {
    const missing = render([market({ analysis: null })]);
    expect(missing).toContain('AI forecast unavailable');
    expect(missing).toContain('href="/market/m-1"');
    expect(missing).not.toContain('64%');
  });
});
