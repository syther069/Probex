import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { isPrelaunchGatedPath } from '@/lib/network-selection';
import { NetworkGateView } from '@/components/network/NetworkGate';
import { showTestnetBanner } from '@/components/layout/TestnetBanner';

const page = <p>TESTNET MARKETS</p>;
const gate = (network: 'testnet' | 'mainnet', ready: boolean, pathname: string) =>
  renderToStaticMarkup(<NetworkGateView network={network} ready={ready} pathname={pathname}>{page}</NetworkGateView>);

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
    expect(html).not.toContain('TESTNET MARKETS');
  });

  it('before mount renders both, each marked for the CSS to pick from <html data-network>', () => {
    const html = gate('testnet', false, '/markets');
    expect(html).toMatch(/data-only-network="testnet"[^>]*>\s*<p>TESTNET MARKETS/);
    expect(html).toMatch(/data-only-network="mainnet"/);
  });

  it('renders the page as is on testnet and on ungated pages', () => {
    expect(gate('testnet', true, '/markets')).toBe('<p>TESTNET MARKETS</p>');
    expect(gate('mainnet', true, '/terms')).toBe('<p>TESTNET MARKETS</p>');
    expect(gate('mainnet', false, '/docs')).toBe('<p>TESTNET MARKETS</p>');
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
