import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { isPrelaunchGatedPath } from '@/lib/network-selection';
import { NetworkGateView } from '@/components/network/NetworkGate';
import { showTestnetBanner } from '@/components/layout/TestnetBanner';

const page = <p>TESTNET MARKETS</p>;
const gate = (network: 'testnet' | 'mainnet', ready: boolean, pathname: string) =>
  renderToStaticMarkup(<NetworkGateView enabled network={network} ready={ready} pathname={pathname}>{page}</NetworkGateView>);

describe('prelaunch gating', () => {
  it('gates app pages, not docs, legal or ops pages', () => {
    for (const p of ['/markets', '/market/42', '/portfolio', '/leaderboard', '/ai-leaderboard', '/feed', '/analytics',
      '/world-cup', '/transaction/0xabc', '/profile', '/profile/0xabc']) {
      expect(isPrelaunchGatedPath(p), p).toBe(true);
    }
    for (const p of ['/', '/docs', '/docs/contracts', '/guide', '/terms', '/privacy', '/support', '/status',
      '/whitepaper', '/ops/intents', '/marketsx']) {
      expect(isPrelaunchGatedPath(p), p).toBe(false);
    }
  });

  it('shows only the prelaunch panel on a gated page once mainnet is known', () => {
    const html = gate('mainnet', true, '/markets');
    expect(html).toContain('Probex on Arc mainnet is launching after audit');
    expect(html).toContain('Go to testnet');
    expect(html).toMatch(/<div data-only-network="testnet" hidden="">/);
  });

  it('keeps the page in the same wrapper before and after mount, so hydration never remounts it', () => {
    const wrapper = /^<div data-only-network="testnet"(?: hidden="")?><p>TESTNET MARKETS<\/p><\/div>/;
    for (const [network, ready] of [['testnet', false], ['testnet', true], ['mainnet', false], ['mainnet', true]] as const) {
      expect(gate(network, ready, '/markets'), `${network} ready=${ready}`).toMatch(wrapper);
    }
    expect(gate('testnet', true, '/markets')).not.toContain('launching after audit');
    expect(gate('testnet', false, '/markets')).toMatch(/data-only-network="mainnet"/);
  });

  it('renders ungated pages as is', () => {
    expect(gate('mainnet', true, '/terms')).toBe('<p>TESTNET MARKETS</p>');
    expect(gate('mainnet', false, '/docs')).toBe('<p>TESTNET MARKETS</p>');
  });

  it('renders every page as is when the network switch is off', () => {
    const html = renderToStaticMarkup(<NetworkGateView enabled={false} network="mainnet" ready pathname="/markets">{page}</NetworkGateView>);
    expect(html).toBe('<p>TESTNET MARKETS</p>');
  });

  it('hides testnet-only content and shows mainnet-only content from the first frame', () => {
    const css = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8');
    expect(css).toContain("html[data-network='mainnet'] [data-only-network='testnet']");
    expect(css).toContain("html:not([data-network='mainnet']) [data-only-network='mainnet']");
  });

  it('shows the testnet banner only on testnet', () => {
    expect(showTestnetBanner('testnet')).toBe(true);
    expect(showTestnetBanner('mainnet')).toBe(false);
  });
});
