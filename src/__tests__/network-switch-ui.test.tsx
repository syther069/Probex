import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SwitchingOverlayView } from '@/components/network/SwitchingOverlay';
import { NetworkPillView } from '@/components/layout/NetworkPill';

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

describe('network pill', () => {
  it('names the network and marks mainnet prelaunch', () => {
    const testnet = renderToStaticMarkup(<NetworkPillView network="testnet" open={false} onToggle={() => {}} onChoose={() => {}} />);
    expect(testnet).toContain('aria-label="Network: Arc Testnet. Change network"');
    expect(testnet).not.toContain('Prelaunch');
    const mainnet = renderToStaticMarkup(<NetworkPillView network="mainnet" open={false} onToggle={() => {}} onChoose={() => {}} />);
    expect(mainnet).toContain('Arc');
    expect(mainnet).toContain('Prelaunch');
    expect(mainnet).not.toContain('Real USDC');
  });

  it('lists both networks when open', () => {
    const html = renderToStaticMarkup(<NetworkPillView network="testnet" open onToggle={() => {}} onChoose={() => {}} />);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('role="menu"');
    expect(html.match(/role="menuitemradio"/g)).toHaveLength(2);
    expect(html).toContain('aria-checked="true"');
  });
});

describe('the switch is reachable on every screen size', () => {
  it('appears in the mobile drawer', async () => {
    const { SidebarDrawer } = await import('@/components/layout/AppSidebar');
    const html = renderToStaticMarkup(<SidebarDrawer open onClose={() => {}} pathname="/markets" />);
    expect(html).toContain('Change network');
  });

  it('shows in the app header from 1024px, where the drawer stops', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src/components/layout/AppFrame.tsx', 'utf8');
    expect(src).toContain('<NetworkPill className="hidden lg:inline-flex" />');
  });
});
