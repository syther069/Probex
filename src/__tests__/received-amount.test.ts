import { describe, expect, it } from 'vitest';
import { receivedAmount } from '@/lib/received-amount';

describe('the "Received" message in the top bar', () => {
  const a = (amount: number) => ({ owner: 'testnet:0xaaa', amount });
  const b = (amount: number) => ({ owner: 'testnet:0xbbb', amount });
  it('reports money that arrived in the same wallet', () => {
    expect(receivedAmount(a(10), a(23.27))).toBeCloseTo(13.27);
  });
  it('says nothing when another wallet, or the same one on another network, holds more', () => {
    expect(receivedAmount(a(10), b(4_795.29))).toBeNull();
    expect(receivedAmount(a(10), { owner: 'mainnet:0xaaa', amount: 50 })).toBeNull();
  });
  it('says nothing on the first reading, for a payment out, or for a cent of rounding', () => {
    expect(receivedAmount(null, a(10))).toBeNull();
    expect(receivedAmount(a(10), a(4))).toBeNull();
    expect(receivedAmount(a(10), a(10.005))).toBeNull();
  });
});
