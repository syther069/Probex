import { formatUnits } from 'viem';
import type { CallResult } from './circle';
import { canAfford } from './reserve';
import type { AccountStatus } from './state';
import { MIN_TRADE_USDC } from '@/lib/trade-limits';


/** Event the sign-in UI listens for; dispatched when a trade button is pressed while signed out. */
export const OPEN_SIGNIN_EVENT = 'probex:open-signin';
export const requestSignIn = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(OPEN_SIGNIN_EVENT));
};

export function tradeButtonState(i: {
  status: AccountStatus; balance: bigint | null; amount: bigint; tradingOpen: boolean; side: 'YES' | 'NO';
}): { enabled: boolean; label: string } {
  if (i.status === 'signed-out') return { enabled: true, label: 'Sign in to trade' };
  if (i.status === 'read-only') return { enabled: true, label: 'Reconnect wallet' };
  if (i.status === 'restoring') return { enabled: false, label: 'Loading account' };
  if (!i.tradingOpen) return { enabled: false, label: 'Trading closed' };
  if (i.balance === null) return { enabled: false, label: 'Loading balance' };
  if (i.amount <= 0n) return { enabled: false, label: 'Enter an amount' };
  if (i.amount < MIN_TRADE_USDC) return { enabled: false, label: 'Minimum is 1 USDC' };
  if (!canAfford(i.balance, i.amount)) {
    return { enabled: false, label: i.amount > i.balance ? 'Not enough USDC' : 'Add USDC to cover the network fee' };
  }
  return { enabled: true, label: `Buy ${i.side}` };
}

const usdc = (v: bigint) => `${formatUnits(v, 6)} USDC`;

export type SendMessage = { kind: 'success' | 'pending' | 'reverted' | 'cancelled'; text: string };

/** Plain-language outcome of `send()`. Cancelling is not an error. */
export function describeSendResult(r: CallResult | 'cancelled'): SendMessage {
  if (r === 'cancelled') return { kind: 'cancelled', text: 'Cancelled' };
  if (r.status === 'success') {
    return { kind: 'success', text: r.feeUsdc !== null ? `Done. Network fee ${usdc(r.feeUsdc)}.` : 'Done.' };
  }
  if (r.status === 'pending') {
    return { kind: 'pending', text: `Pending. It has been sent and is not confirmed yet. Reference ${r.userOpHash}.` };
  }
  return { kind: 'reverted', text: 'The transaction was rejected on chain, so nothing changed. The price may have moved. Try again.' };
}

/** True while a trade is sent but not confirmed: the button stays locked so a second click cannot repeat it. */
export const tradeLocked = (r: CallResult | 'cancelled' | null): boolean => r !== null && r !== 'cancelled' && r.status === 'pending';
