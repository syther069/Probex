import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from '@/proxy';

// These cover the network switch itself, so they run with it on (a testnet build with NEXT_PUBLIC_NETWORK_SWITCH=true).
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'true');
});
afterEach(() => vi.unstubAllEnvs());

function run(url: string) {
  return proxy(new NextRequest(url));
}

describe('proxy network selection', () => {
  it('sets the cookie and forwards the header for a valid ?network=', () => {
    vi.stubEnv('MAINTENANCE_MODE', 'false');
    const res = run('https://x.test/markets?network=Mainnet');
    expect(res.headers.get('set-cookie')).toContain('probex-network=mainnet');
    expect(res.headers.get('x-middleware-request-x-probex-network')).toBe('mainnet');
  });

  it('ignores an unknown value', () => {
    vi.stubEnv('MAINTENANCE_MODE', 'false');
    const res = run('https://x.test/markets?network=foo');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('x-middleware-request-x-probex-network')).toBeNull();
  });

  it('does nothing without the param', () => {
    vi.stubEnv('MAINTENANCE_MODE', 'false');
    expect(run('https://x.test/markets').headers.get('set-cookie')).toBeNull();
  });

  it('keeps the maintenance page first', async () => {
    vi.stubEnv('MAINTENANCE_MODE', 'true');
    const res = run('https://x.test/markets?network=mainnet');
    expect(res.status).toBe(503);
    expect(res.headers.get('set-cookie')).toBeNull();
  });
});
