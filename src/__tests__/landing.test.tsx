import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import LandingView from '@/components/landing/LandingView';
import LandingHeader, { LANDING_SECTIONS } from '@/components/layout/LandingHeader';
import { MAINNET_LIMITS_USDC } from '@/lib/networks';
import { toListedMarket } from '@/lib/exchange/listed';
import { readMarket } from '@/lib/exchange/types';
import type { SerializableMarket } from '@/lib/markets';
import { marketJson } from './fixtures/exchange';

vi.mock('next/navigation', () => ({ usePathname: () => '/' }));

const market = (over: Record<string, unknown>) => ({
  marketId: 'm-1', protocolVersion: 2, category: 'ECONOMICS', question: 'Will the Fed cut rates in December?',
  resolutionTime: Math.floor(Date.now() / 1000) + 86_400, resolved: false, outcome: 'PENDING', status: 'OPEN',
  followPool: '0', fadePool: '0',
  analysis: { prediction: 'YES', probability: 64, confidence: 70, agreement: { agree: 3, total: 4, family: null } },
  ...over,
}) as unknown as SerializableMarket;

const render = (markets: SerializableMarket[] | null, network: 'testnet' | 'mainnet' = 'testnet') => renderToStaticMarkup(<LandingView markets={markets} network={network} />).replace(/<!-- -->/g, '');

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

describe('Landing page on mainnet', () => {
  const day = Math.floor(Date.now() / 1000) + 86_400;
  const level = (cents: number) => ({ cents, amount: '1000000' });
  const listed = { ...toListedMarket(readMarket({ ...marketJson(), book: { bids: [level(40)], asks: [level(44)] } })), resolutionTime: day };
  const html = render([listed], 'mainnet');
  const words = html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&rsquo;/g, '\u2019').replace(/\s+/g, ' ');

  it('speaks of real USDC and never of test money, except where it sends a visitor who only wants to try', () => {
    expect(words).toContain('Built on Arc \u00b7 real USDC');
    expect(words).toContain('Is this real money? Yes.');
    expect(words.replace(/To try Probex without real money.*?above\./, '')).not.toMatch(/test USDC|no real value|Arc Testnet with|faucet/i);
    expect(words).not.toMatch(/not live yet|comes after|not open/i);
  });

  it('says that it is new and not audited by an outside firm, and names the limits of the contract', () => {
    expect(words).toContain('No outside firm has audited it');
    const { order, market, total } = MAINNET_LIMITS_USDC;
    for (const [name, limit] of [['One order', order], ['One market', market], ['All markets together', total]] as const) expect(words).toMatch(new RegExp(`${name} .{0,140}Up to ${limit} USDC`));
  });

  it('offers nothing that mainnet does not have: no pool, no passkey, no claim', () => {
    expect(words).not.toMatch(/No order book|Sign in with a passkey or|\bredeem|at the current price until/i);
    expect(words).not.toMatch(/AI forecasts? (is|are) on Arc Testnet|do not have one yet|No AI forecast on mainnet/);
    expect(words).toContain('X Intents run on Arc Testnet today');
  });

  it('shows a market of the exchange with the price of its orders, and links to it', () => {
    expect(html).toContain(`href="/market/${listed.marketId}"`);
    expect(listed.exchange!.yesPrice).not.toBeNull();
    expect(words).toContain(`YES ${Math.round(listed.exchange!.yesPrice! * 100)}\u00a2`);
  });

  it('shows the AI forecast of a market as testnet does, and says so where there is none', () => {
    const analysis = { prediction: 'YES', probability: 62, confidence: 60, agreement: { agree: 2, total: 3, family: 'Grok' } };
    const plain = (of: unknown) => render([of as SerializableMarket], 'mainnet').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const withAi = plain({ ...listed, analysis });
    for (const part of ['AI forecast 62% YES', 'AI says 62% YES', '2 of 3 agents agree', 'See an AI forecast next to the live price', 'Where do the AI forecasts come from?', 'Can the AI decide who wins?']) expect(withAi).toContain(part);
    expect(plain(listed)).toContain('AI forecast unavailable'); expect(plain(listed)).not.toMatch(/AI says/);
  });

  it('draws no price where there is none: half and half would look like 50%', () => {
    const none = render([{ ...listed, exchange: { ...listed.exchange!, yesPrice: null } }], 'mainnet');
    expect(none).toContain('No price yet');
    // Each side is pushed out of the track by what it does not have: YES at 42 is pushed 58 to the left.
    expect(none).not.toContain('translateX(calc(-50%');
    expect(none).toContain('translateX(calc(-100%');
    expect(html).toContain('translateX(calc(-58%');
  });

  it('does not count markets it could not read', () => {
    expect(render([], 'mainnet')).toMatch(/<dt>0<\/dt><dd>markets open/);
    const unread = render(null, 'mainnet');
    expect(unread).not.toMatch(/<dt>0<\/dt><dd>markets open/);
    expect(unread).toContain('could not be read');
  });
});

describe('Landing page on testnet', () => {
  it('stays as it was, without the sentence that mainnet comes later', () => {
    const words = render([market({})]).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    for (const part of ['Built on Arc \u00b7 test USDC, no real value', 'Every market settles on Arc Testnet.', 'No order book to learn', 'Is this real money?', 'Try a trade with test USDC.']) expect(words).toContain(part);
    expect(words).not.toMatch(/mainnet comes|Not live yet/i);
    expect(words).not.toMatch(/on Arc Testnet today/);
  });
});
