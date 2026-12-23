import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state: { header: string | null; cookie: string | undefined } = { header: null, cookie: undefined };

vi.mock('next/headers', () => ({
  headers: async () => ({ get: (name: string) => (name === 'x-probex-network' ? state.header : null) }),
  cookies: async () => ({
    get: (name: string) => (name === 'probex-network' && state.cookie !== undefined ? { value: state.cookie } : undefined),
  }),
}));

import { getRequestNetwork } from '@/lib/request-network';

// These cover the network switch itself, so they run with it on (a testnet build with NEXT_PUBLIC_NETWORK_SWITCH=true).
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'true');
});
afterEach(() => vi.unstubAllEnvs());

beforeEach(() => {
  state.header = null;
  state.cookie = undefined;
});

describe('getRequestNetwork', () => {
  it('prefers the header set by the proxy', async () => {
    state.header = 'mainnet';
    state.cookie = 'testnet';
    expect(await getRequestNetwork()).toBe('mainnet');
  });

  it('falls back to the cookie', async () => {
    state.cookie = 'mainnet';
    expect(await getRequestNetwork()).toBe('mainnet');
  });

  it('defaults to testnet', async () => {
    expect(await getRequestNetwork()).toBe('testnet');
    state.cookie = 'junk';
    expect(await getRequestNetwork()).toBe('testnet');
  });
});
