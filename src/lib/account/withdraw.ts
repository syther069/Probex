import { formatUnits, isAddress, parseUnits, type Address } from 'viem';
import { GAS_RESERVE_USDC, spendable } from './reserve';

export type WithdrawCheck = { ok: true; amount: bigint } | { ok: false; reason: string };

/** Pure check for the withdraw form. `amount` is the text the user typed (USDC, up to 6 decimals). */
export function validateWithdraw(i: { to: string; amount: string; balance: bigint; self?: Address | null }): WithdrawCheck {
  if (!isAddress(i.to)) return { ok: false, reason: 'Enter a valid Arc address' };
  if (i.self && i.to.toLowerCase() === i.self.toLowerCase()) return { ok: false, reason: 'That is this account' };
  let amount = 0n;
  if (/^\d*\.?\d{0,6}$/.test(i.amount.trim()) && i.amount.trim() !== '.') {
    try { amount = parseUnits(i.amount.trim() || '0', 6); } catch { amount = 0n; }
  }
  if (amount <= 0n) return { ok: false, reason: 'Enter an amount' };
  if (amount > spendable(i.balance)) return { ok: false, reason: `Leave ${formatUnits(GAS_RESERVE_USDC, 6)} USDC for network fees` };
  return { ok: true, amount };
}

/** What the Max button fills in. */
export const maxWithdrawAmount = (balance: bigint): string => formatUnits(spendable(balance), 6);
