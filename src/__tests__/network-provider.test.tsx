import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NETWORK_INIT_SCRIPT, readNetworkCookie } from '@/lib/network-selection';
import { applyNetwork, NetworkProvider, useNetwork } from '@/components/network/NetworkProvider';

// These cover the network switch itself, so they run with it on (a testnet build with NEXT_PUBLIC_NETWORK_SWITCH=true).
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'true');
});
afterEach(() => vi.unstubAllEnvs());

function runInitScript(cookie: string) {
  const attrs: Record<string, string> = {};
  const documentElement = { setAttribute: (k: string, v: string) => { attrs[k] = v; } };
  new Function('document', NETWORK_INIT_SCRIPT)({ cookie, documentElement });
  return attrs['data-network'];
}

function Probe() {
  const { network, config, ready } = useNetwork();
  return <span>{`${network}|${config.chainId}|${ready}`}</span>;
}

describe('reading the network cookie', () => {
  it('finds the cookie among others and normalises it', () => {
    expect(readNetworkCookie('a=1; probex-network=Mainnet; b=2')).toBe('mainnet');
    expect(readNetworkCookie('probex-network=testnet')).toBe('testnet');
    expect(readNetworkCookie('xprobex-network=testnet')).toBe('mainnet');
    expect(readNetworkCookie('probex-network=junk')).toBe('mainnet');
    expect(readNetworkCookie('')).toBe('mainnet');
  });
});

describe('NETWORK_INIT_SCRIPT', () => {
  it('marks <html> before paint', () => {
    expect(runInitScript('probex-network=mainnet')).toBe('mainnet');
    expect(runInitScript('theme=dark; probex-network=testnet')).toBe('testnet');
    expect(runInitScript('probex-network=junk')).toBe('mainnet');
    expect(runInitScript('')).toBe('mainnet');
  });
});

describe('applyNetwork', () => {
  it('writes the cookie and the <html> attribute', () => {
    const attrs: Record<string, string> = {};
    const doc = { cookie: '', documentElement: { setAttribute: (k: string, v: string) => { attrs[k] = v; } } };
    applyNetwork('mainnet', doc);
    expect(doc.cookie).toBe('probex-network=mainnet; Path=/; Max-Age=31536000; SameSite=Lax');
    expect(attrs['data-network']).toBe('mainnet');
  });
});

describe('NetworkProvider', () => {
  it('renders mainnet, the first visit, on the server and before mount', () => {
    const html = renderToStaticMarkup(<NetworkProvider><Probe /></NetworkProvider>);
    expect(html).toContain('mainnet|5042|false');
  });
});
