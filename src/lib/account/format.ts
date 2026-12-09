import type { Address } from 'viem';

/** 6-decimal USDC as a short display string, rounded down to cents ("12.34"). Tiny non-zero amounts read "<0.01". */
export function formatUsdc(value: bigint): string {
  if (value > 0n && value < 10_000n) return '<0.01';
  const cents = value / 10_000n;
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${whole}.${(cents % 100n).toString().padStart(2, '0')}`;
}

export const shortAddress = (a: Address | string): string => `${a.slice(0, 6)}…${a.slice(-4)}`;
