import type { AccountCall } from './calls';
import type { CallResult, ProbexSmartAccount } from './circle';

export type AccountStatus = 'signed-out' | 'restoring' | 'signed-in' | 'read-only';
export type AccountState = { status: AccountStatus; account: ProbexSmartAccount | null };
export type AccountEvent =
  | { type: 'RESTORE_START' }
  | { type: 'SIGNED_IN'; account: ProbexSmartAccount }
  | { type: 'WALLET_DISCONNECTED' }
  | { type: 'WALLET_RECONNECTED' }
  | { type: 'WALLET_SWITCHED' }
  | { type: 'SIGN_OUT' };

export const initialState: AccountState = { status: 'signed-out', account: null };

const isWalletOwned = (s: AccountState) => s.account?.owner === 'wallet';

/** Wallet events only matter for wallet-owned accounts; a passkey account ignores them. */
export function reducer(state: AccountState, event: AccountEvent): AccountState {
  switch (event.type) {
    case 'RESTORE_START': return { status: 'restoring', account: null };
    case 'SIGNED_IN': return { status: 'signed-in', account: event.account };
    case 'WALLET_DISCONNECTED': return state.status === 'signed-in' && isWalletOwned(state) ? { ...state, status: 'read-only' } : state;
    case 'WALLET_RECONNECTED': return state.status === 'read-only' ? { ...state, status: 'signed-in' } : state;
    case 'WALLET_SWITCHED': return isWalletOwned(state) ? initialState : state;
    case 'SIGN_OUT': return initialState;
  }
}

/**
 * Sends only for a signed-in account. A cancelled passkey or wallet prompt resolves to 'cancelled' (no error, no state
 * change); every other failure propagates. Read-only and signed-out states never reach the wrapper.
 */
export async function guardedSend(
  state: AccountState,
  calls: AccountCall[],
  deps: { send: (a: ProbexSmartAccount, calls: AccountCall[]) => Promise<CallResult>; isCancel: (e: unknown) => boolean },
): Promise<CallResult | 'cancelled'> {
  if (state.status === 'read-only') throw new Error('Reconnect your wallet to continue.');
  if (state.status !== 'signed-in' || !state.account) throw new Error('Sign in to continue.');
  try {
    return await deps.send(state.account, calls);
  } catch (e) {
    if (deps.isCancel(e)) return 'cancelled';
    throw e;
  }
}
