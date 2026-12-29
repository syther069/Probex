const DASH = '—';

const valid = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/** Probability 0..1 as a share price in cents: 0.62 -> "62c". */
export function formatCents(p: number | null | undefined): string {
  if (!valid(p)) return DASH;
  const cents = p * 100;
  if (cents > 0 && cents < 1) return '<1c';
  if (cents < 100 && cents > 99) return '>99c';
  return `${Math.round(cents)}c`;
}

/** Probability 0..1 as a percent: 0.555 -> "56%". */
export function formatPct(p: number | null | undefined, digits = 0): string {
  if (!valid(p)) return DASH;
  return `${(p * 100).toFixed(digits)}%`;
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usdCompact = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });

/** USDC amount; says "test USDC" on testnet so nobody mistakes it for real money. */
export function formatUsdc(n: number | null | undefined, { test, compact = false }: { test: boolean; compact?: boolean }): string {
  if (!valid(n)) return DASH;
  return `${(compact ? usdCompact : usd).format(n)} ${test ? 'test USDC' : 'USDC'}`;
}

/** USDC units (6 decimals) as dollars, cut to whole cents: a balance never looks larger than it is. */
export const wholeCents = (raw: bigint): number => Number(raw / 10_000n) / 100;

/** The unit for USDC amounts: "test USDC" on testnet, "USDC" on mainnet. */
export function usdcUnit(test: boolean): string {
  return test ? 'test USDC' : 'USDC';
}

/** Plain dollar amount without the currency label, for dense tables. */
export function formatUsd(n: number | null | undefined, compact = false): string {
  if (!valid(n)) return DASH;
  return (compact ? usdCompact : usd).format(n);
}

/** Signed change in percentage points: 0.031 -> "+3.1 pts". */
export function formatPointsChange(delta: number | null | undefined): string {
  if (!valid(delta)) return DASH;
  const pts = delta * 100;
  return `${pts > 0 ? '+' : pts < 0 ? '−' : ''}${Math.abs(pts).toFixed(1)} pts`;
}
