import { describe, expect, it } from 'vitest';
import { marketShareUrl } from '@/components/markets/ShareOnX';

describe('market share links carry the network', () => {
  it('adds ?network= so a shared link opens on the same network', () => {
    expect(marketShareUrl('https://arc-signal.xyz', '42', 'testnet')).toBe('https://arc-signal.xyz/market/42?network=testnet');
    expect(marketShareUrl('http://localhost:3004', 'v2:0xAb', 'mainnet')).toBe('http://localhost:3004/market/v2%3A0xAb?network=mainnet');
  });
});
