import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SwitchingOverlayView } from '@/components/network/SwitchingOverlay';
import { readdirSync, readFileSync } from 'node:fs';
import NetworkBar, { NetworkBarView } from '@/components/network/NetworkBar';
import { NetworkProvider } from '@/components/network/NetworkProvider';
import NetworkPill from '@/components/layout/NetworkPill';

// These cover the network switch itself, so they run with it on (a testnet build with NEXT_PUBLIC_NETWORK_SWITCH=true).
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'true');
});
afterEach(() => vi.unstubAllEnvs());

describe('switching overlay', () => {
  it('shows the step label and a progress bar', () => {
    const html = renderToStaticMarkup(<SwitchingOverlayView step={{ index: 1, label: 'Loading markets' }} />);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('Loading markets');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="50"');
  });

  it('is done at the last step', () => {
    const html = renderToStaticMarkup(<SwitchingOverlayView step={{ index: 3, label: 'Ready' }} />);
    expect(html).toContain('aria-valuenow="100"');
    expect(html).toContain('aria-busy="false"');
  });
});

const { path } = vi.hoisted(() => ({ path: { now: '/markets' } }));
vi.mock('next/navigation', () => ({ usePathname: () => path.now }));

describe('the network bar', () => {
  const bar = (network: 'testnet' | 'mainnet', pathname = '/markets') =>
    renderToStaticMarkup(<NetworkBarView network={network} pathname={pathname} onSwitch={() => {}} />);

  it('says which money the page is about, and has one button to the other network', () => {
    const real = bar('mainnet');
    expect(real).toContain('Arc mainnet');
    expect(real).toContain('Real USDC');
    expect(real).not.toContain('Test USDC');
    expect(real).toContain('Switch to testnet');
    const test = bar('testnet');
    expect(test).toContain('Arc Testnet');
    expect(test).toContain('Test USDC');
    expect(test).not.toContain('Real USDC');
    expect(test).toContain('Switch to mainnet');
    for (const html of [real, test]) expect(html.match(/<a /g)).toHaveLength(1);
  });

  it('keeps the money and the button on the narrowest phone, and leaves the name of the network out there', () => {
    expect(bar('mainnet')).toMatch(/<span class="max-\[374px\]:hidden[^"]*">Arc mainnet<\/span>/);
    expect(bar('mainnet')).toMatch(/<strong class="font-semibold">Real USDC<\/strong>/);
  });

  it('is a link, so it works before the page has loaded its code', () => {
    expect(bar('mainnet', '/portfolio')).toContain('href="/portfolio?network=testnet"');
    expect(bar('testnet', '/docs/faq')).toContain('href="/docs/faq?network=mainnet"');
  });

  it('goes from a market to the list, because a market is on one network only', () => {
    expect(bar('mainnet', '/market/0xabc')).toContain('href="/markets?network=testnet"');
  });

  it('is right in the first picture: the server sends both, and the page shows the one of its network', () => {
    const html = renderToStaticMarkup(<NetworkProvider><NetworkBar /></NetworkProvider>);
    expect(html).toMatch(/<div data-only-network="testnet"[^>]*>.*?Test USDC/);
    expect(html).toMatch(/<div data-only-network="mainnet"[^>]*>.*?Real USDC/);
  });

  it('is not there while the switch is off, and the plain label is', () => {
    vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'false');
    expect(renderToStaticMarkup(<NetworkProvider><NetworkBar /></NetworkProvider>)).toBe('');
    expect(renderToStaticMarkup(<NetworkPill />)).toContain('Arc Testnet');
    vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'true');
    expect(renderToStaticMarkup(<NetworkPill />)).toBe('');
  });

  it('is on every page: the layout has it above every header, and what sticks to the top makes room', () => {
    const read = (file: string) => readFileSync(file, 'utf8');
    expect(read('src/app/layout.tsx')).toMatch(/<NetworkBar \/>[\s\S]*<AppFrame>/);
    expect(read('src/app/layout.tsx')).toContain("data-net-bar={networkSwitchOn() ? '' : undefined}");
    expect(read('src/app/globals.css')).toMatch(/:root \{ --net-bar: 0px; \}/);
    const code = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx$/.test(f) && !f.includes('__tests__') && !f.endsWith('NetworkBar.tsx'));
    for (const file of code) {
      for (const line of read(`src/${file}`).split('\n')) {
        expect(line, file).not.toMatch(/\bsticky\b.*[\s":]top-\d/);
      }
    }
  });
});
