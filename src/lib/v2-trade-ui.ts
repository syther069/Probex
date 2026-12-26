import { formatUnits, parseUnits } from 'viem';
import { formatNumber } from '@/lib/format-time';

/** Shared by the V2 buy and sell modals. */
export const SLIPPAGE_BPS = 250n;
/** The SLIPPAGE_BPS cushion as text, such as "2.5%". */
export const SLIPPAGE_LABEL = `${Number(SLIPPAGE_BPS) / 100}%`;
/** The least a trade accepts: the quote less the slippage cushion. */
export const minAfterSlippage = (amount: bigint): bigint => amount * (10_000n - SLIPPAGE_BPS) / 10_000n;

export function parseUsdc(value: string): bigint | null {
  if (!/^\d*(?:\.\d{0,6})?$/.test(value)) return null;
  try {
    return value && Number(value) > 0 ? parseUnits(value, 6) : 0n;
  } catch {
    return null;
  }
}

export function formatUsdc(value: bigint | number | undefined, unit = 'USDC'): string {
  if (value === undefined) return '—';
  const n = typeof value === 'bigint' ? Number(formatUnits(value, 6)) : value;
  return `${formatNumber(n, { maximumFractionDigits: 2 })} ${unit}`;
}

/** An error whose message is already written for the user, so friendlyError shows it as it is. */
export class PlainError extends Error {}

export function friendlyError(error: unknown): string {
  if (error instanceof PlainError) return error.message;
  const raw = error instanceof Error ? error.message : String(error);
  const lower = raw.toLowerCase();
  if (lower.includes('user rejected') || lower.includes('user denied')) return 'Transaction cancelled in wallet.';
  if (lower.includes('chain mismatch') || lower.includes('wrong network')) return 'Wrong network. Switch to Arc in your wallet and try again.';
  if (lower.includes('insufficient native usdc') || (lower.includes('gas') && lower.includes('insufficient'))) return 'Not enough USDC left for the network fee. Try a smaller amount.';
  if (lower.includes('market expired') || lower.includes('market already resolved')) return 'This market has closed and no longer accepts trades.';
  if (lower.includes('market does not exist')) return 'This market was not found on Arc.';
  if (lower.includes('nonce')) return 'Transaction conflict. Please wait a moment and try again.';
  if (lower.includes('429') || lower.includes('rate limit')) return 'Too many requests. Please wait a few seconds and try again.';
  if (lower.includes('slippage')) return 'The price moved, or this market is too small for this trade. Try a smaller amount.';
  if (lower.includes('insufficient') || lower.includes('exceeds the balance')) return 'Insufficient balance for this transaction.';
  if (lower.includes('allowance')) return 'Allowance is too low. Please approve again.';
  if (lower.includes('exposurelimitexceeded')) return 'This is above the money limit for this market or for all markets together. Try a smaller amount.';
  if (lower.includes('exposurepaused')) return 'Trading on this market is paused right now.';
  if (lower.includes('expired')) return 'The trade expired before it was confirmed. Please try again.';
  if (lower.includes('tradingclosed')) return 'Trading on this market has closed (it stops shortly before the market closes).';
  if (lower.includes('marketunavailable') || lower.includes('invalidstate')) return 'This market is not open for trading.';
  if (lower.includes('failed to fetch') || lower.includes('network')) return 'Network error — please check your connection and try again.';
  const first = raw.split(/(?:Details:|Docs:|Contract Call:|Version:)/i)[0].trim();
  return first.length > 140 ? `${first.slice(0, 137)}…` : first || 'Something went wrong. Please try again.';
}
