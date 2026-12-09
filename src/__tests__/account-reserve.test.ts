import { describe, expect, it } from 'vitest';
import { GAS_RESERVE_USDC, canAfford, spendable } from '@/lib/account/reserve';

describe('gas reserve', () => {
  it('reserves 0.05 USDC', () => expect(GAS_RESERVE_USDC).toBe(50_000n));
  it('spendable is never negative and excludes the reserve', () => {
    expect(spendable(0n)).toBe(0n);
    expect(spendable(49_999n)).toBe(0n);
    expect(spendable(50_000n)).toBe(0n);
    expect(spendable(50_001n)).toBe(1n);
    expect(spendable(2_000_000n)).toBe(1_950_000n);
  });
  it('canAfford keeps the reserve', () => {
    expect(canAfford(1_050_000n, 1_000_000n)).toBe(true);
    expect(canAfford(1_049_999n, 1_000_000n)).toBe(false);
    expect(canAfford(1_000_000n, 0n)).toBe(true);
  });
});
