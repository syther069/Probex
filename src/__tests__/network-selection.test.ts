import { describe, expect, it } from 'vitest';
import {
  defaultNetwork,
  NETWORK_COOKIE,
  NETWORK_HEADER,
  networkCookie,
  parseNetwork,
  selectNetwork,
  withNetwork,
} from '@/lib/network-selection';

describe('network selection', () => {
  it('names the cookie and header', () => {
    expect(NETWORK_COOKIE).toBe('probex-network');
    expect(NETWORK_HEADER).toBe('x-probex-network');
  });

  it('normalises and rejects network values', () => {
    expect(parseNetwork(' MAINNET ')).toBe('mainnet');
    expect(parseNetwork('Testnet')).toBe('testnet');
    expect(parseNetwork('foo')).toBeNull();
    expect(parseNetwork('')).toBeNull();
    expect(parseNetwork(null)).toBeNull();
    expect(parseNetwork(undefined)).toBeNull();
  });

  it('shows mainnet on the first visit, now that it is open', () => {
    expect(defaultNetwork()).toBe('mainnet');
    expect(selectNetwork({})).toBe('mainnet');
  });

  it('prefers the URL param, then the cookie, then the default', () => {
    expect(selectNetwork({ param: 'mainnet', cookie: 'testnet' })).toBe('mainnet');
    expect(selectNetwork({ param: 'junk', cookie: 'testnet' })).toBe('testnet');
    expect(selectNetwork({ param: null, cookie: 'junk' })).toBe('mainnet');
  });

  it('adds or replaces the network param and keeps the link form', () => {
    expect(withNetwork('/market/42?tab=chart', 'mainnet')).toBe('/market/42?tab=chart&network=mainnet');
    expect(withNetwork('/markets', 'testnet')).toBe('/markets?network=testnet');
    expect(withNetwork('/market/7#trade', 'testnet')).toBe('/market/7?network=testnet#trade');
    expect(withNetwork('https://arc-signal.xyz/market/42?network=testnet', 'mainnet'))
      .toBe('https://arc-signal.xyz/market/42?network=mainnet');
  });

  it('builds the cookie value', () => {
    expect(networkCookie('mainnet')).toBe('probex-network=mainnet; Path=/; Max-Age=31536000; SameSite=Lax');
  });
});
