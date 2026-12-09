'use client';

import { createContext, useContext } from 'react';
import type { Address } from 'viem';
import type { AccountCall } from './calls';
import type { CallResult, ProbexSmartAccount } from './circle';
import type { AccountStatus } from './state';

export type ProbexAccountApi = {
  status: AccountStatus;
  account: ProbexSmartAccount | null;
  address: Address | null;
  /** 6-decimal USDC balance of the account, null until first read. */
  balance: bigint | null;
  signInWithPasskey(mode: 'register' | 'login'): Promise<'ok' | 'cancelled'>;
  signInWithWallet(): Promise<'ok' | 'cancelled'>;
  signOut(): Promise<void>;
  /** One user operation. Throws unless signed in; resolves 'cancelled' when the user dismisses the prompt. */
  send(calls: AccountCall[], label: string): Promise<CallResult | 'cancelled'>;
  refreshBalance(): Promise<void>;
  /** Makes sure the server session cookie belongs to this account, signing in again if it does not. */
  ensureSession(): Promise<'ok' | 'cancelled'>;
};

const disabled = async (): Promise<never> => { throw new Error('Probex accounts are not enabled.'); };

/** Value outside a provider (flag off): signed out, actions throw. */
export const DISABLED_ACCOUNT: ProbexAccountApi = {
  status: 'signed-out',
  account: null,
  address: null,
  balance: null,
  signInWithPasskey: disabled,
  signInWithWallet: disabled,
  signOut: async () => {},
  send: disabled,
  refreshBalance: async () => {},
  ensureSession: disabled,
};

export const AccountContext = createContext<ProbexAccountApi>(DISABLED_ACCOUNT);

export const useProbexAccount = (): ProbexAccountApi => useContext(AccountContext);
