import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-probex-network': 'mainnet' }),
  cookies: async () => ({ get: () => ({ value: 'mainnet' }) }),
}));

import { networkSwitchOn } from '@/lib/network-selection';
import { getRequestNetwork } from '@/lib/request-network';
import { proxy } from '@/proxy';
import { NetworkProvider, useNetwork } from '@/components/network/NetworkProvider';
import NetworkPill from '@/components/layout/NetworkPill';

afterEach(() => vi.unstubAllEnvs());

function build(network: 'testnet' | 'mainnet', flag?: string) {
  vi.stubEnv('MAINTENANCE_MODE', 'false');
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', network);
  if (flag !== undefined) vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', flag);
}

function Probe() {
  const { network, config } = useNetwork();
  return <span>{`${network}|${config.chainId}`}</span>;
}

describe('NEXT_PUBLIC_NETWORK_SWITCH', () => {
  it('is on only when set to true on a testnet build, so a label never claims a chain the app does not use', () => {
    build('testnet', 'true');
    expect(networkSwitchOn()).toBe(true);
    build('testnet', 'false');
    expect(networkSwitchOn()).toBe(false);
    build('testnet', '');
    expect(networkSwitchOn()).toBe(false);
    build('mainnet', 'true');
    expect(networkSwitchOn()).toBe(false);
  });

  describe('when off', () => {
    it('the proxy ignores ?network=', () => {
      build('testnet', 'false');
      const res = proxy(new NextRequest('https://x.test/markets?network=mainnet'));
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(res.headers.get('x-middleware-request-x-probex-network')).toBeNull();
    });

    it('server code gets the build network', async () => {
      build('testnet', 'false');
      expect(await getRequestNetwork()).toBe('testnet');
    });

    it('the app shows the build network', () => {
      build('mainnet', 'false');
      expect(renderToStaticMarkup(<NetworkProvider><Probe /></NetworkProvider>)).toBe('<span>mainnet|5042</span>');
    });

    it('the pill is a plain label with no menu', () => {
      build('testnet', 'false');
      const html = renderToStaticMarkup(<NetworkPill />);
      expect(html).toContain('Arc Testnet');
      expect(html).not.toContain('aria-haspopup');
    });

    it('the layout does not ship the network init script', () => {
      const src = readFileSync('src/app/layout.tsx', 'utf8');
      expect(src).toContain('{networkSwitchOn() && <script dangerouslySetInnerHTML={{ __html: NETWORK_INIT_SCRIPT }} />}');
    });
  });
});
