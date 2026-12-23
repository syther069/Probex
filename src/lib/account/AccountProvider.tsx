'use client';

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { erc20Abi, type Address } from 'viem';
import { useConnection, useConfig } from 'wagmi';
import { getWalletClient } from 'wagmi/actions';
import { arcChain, publicClient } from '@/lib/contracts';
import { ARC_USDC_ADDRESS } from '@/lib/v2_1-trade';
import type { AccountCall } from './calls';
import { isUserCancel } from '@/lib/user-cancel';
import type { ProbexSmartAccount } from './circle';
import { ACCOUNT_CHAIN_ID } from './config';
import { clearCredential, loadCredential, saveCredential } from './credential';
import { loadAccountSdk as loadCircle } from './sdk';
import { guardedSend, initialState, reducer } from './state';
import { AccountContext, type ProbexAccountApi } from './useProbexAccount';

const BALANCE_REFRESH_MS = 30_000;
const SIGNIN_HINT_KEY = 'probex.signin';
const sameAddress = (a?: string | null, b?: string | null) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

function assertChain() {
  if (arcChain.id !== ACCOUNT_CHAIN_ID) throw new Error('Probex accounts work on Arc Testnet only for now.');
}

const hint = {
  get: () => { try { return localStorage.getItem(SIGNIN_HINT_KEY); } catch { return null; } },
  set: (v: 'wallet' | 'passkey') => { try { localStorage.setItem(SIGNIN_HINT_KEY, v); } catch { /* storage unavailable */ } },
  clear: () => { try { localStorage.removeItem(SIGNIN_HINT_KEY); } catch { /* storage unavailable */ } },
};

/** One sign-in signature (nonce, sign, session cookie). The server only ever trusts the address in the cookie. */
async function establishSession(account: ProbexSmartAccount): Promise<void> {
  const nonceRes = await fetch('/api/account/nonce', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: account.address }),
  });
  if (!nonceRes.ok) throw new Error('Could not start sign-in. Try again.');
  const { message } = await nonceRes.json() as { message: string };
  const signature = await (await loadCircle()).signMessage(account, message);
  const sessionRes = await fetch('/api/account/session', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: account.address, message, signature }),
  });
  if (!sessionRes.ok) throw new Error('Sign-in was not accepted. Try again.');
}

export function AccountProvider({ children }: Readonly<{ children: React.ReactNode }>) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [balanceFor, setBalanceFor] = useState<{ address: Address; value: bigint } | null>(null);
  const stateRef = useRef(state);
  useEffect(() => { stateRef.current = state; }, [state]);
  const wagmiConfig = useConfig();
  const wallet = useConnection();
  const address: Address | null = state.account?.address ?? null;
  const balance = balanceFor && balanceFor.address === address ? balanceFor.value : null;

  // Restore without a prompt: a cached passkey credential, or a wallet account once the wallet reconnects.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    const credential = hint.get() === 'wallet' ? null : loadCredential();
    if (!credential) return;
    restored.current = true;
    dispatch({ type: 'RESTORE_START' });
    loadCircle()
      .then((circle) => circle.accountFromPasskey(credential))
      .then((account) => dispatch({ type: 'SIGNED_IN', account }))
      .catch(() => dispatch({ type: 'SIGN_OUT' }));
  }, []);
  useEffect(() => {
    if (restored.current || hint.get() !== 'wallet' || wallet.status !== 'connected') return;
    restored.current = true;
    dispatch({ type: 'RESTORE_START' });
    Promise.all([getWalletClient(wagmiConfig), loadCircle()])
      .then(([walletClient, circle]) => circle.accountFromWallet(walletClient))
      .then((account) => dispatch({ type: 'SIGNED_IN', account }))
      .catch(() => dispatch({ type: 'SIGN_OUT' }));
  }, [wallet.status, wagmiConfig]);

  // Wallet-owned account: follow the wallet. Never keep sending for an account whose owner is gone.
  useEffect(() => {
    const account = state.account;
    if (!account || account.owner !== 'wallet') return;
    if (wallet.status === 'disconnected') dispatch({ type: 'WALLET_DISCONNECTED' });
    else if (wallet.status === 'connected') {
      if (sameAddress(wallet.address, account.ownerAddress)) dispatch({ type: 'WALLET_RECONNECTED' });
      else {
        dispatch({ type: 'WALLET_SWITCHED' });
        hint.clear();
        void fetch('/api/account/session', { method: 'DELETE' }).catch(() => {});
      }
    }
  }, [wallet.status, wallet.address, state.account]);

  const refreshBalance = useCallback(async () => {
    const account = stateRef.current.account;
    if (!account) return;
    try {
      const value = await publicClient.readContract({ address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] });
      if (stateRef.current.account?.address === account.address) setBalanceFor({ address: account.address, value });
    } catch { /* keep the last known balance */ }
  }, []);

  useEffect(() => {
    if (!address) return;
    void refreshBalance();
    const tick = () => { if (document.visibilityState === 'visible') void refreshBalance(); };
    const timer = window.setInterval(tick, BALANCE_REFRESH_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [address, refreshBalance]);

  const finishSignIn = useCallback(async (account: ProbexSmartAccount, kind: 'wallet' | 'passkey'): Promise<'ok' | 'cancelled'> => {
    try {
      await establishSession(account);
    } catch (e) {
      if (isUserCancel(e)) return 'cancelled';
      // The session is only needed for profile saves; ensureSession retries it then. Do not block trading on it.
    }
    hint.set(kind);
    dispatch({ type: 'SIGNED_IN', account });
    return 'ok';
  }, []);

  const signInWithPasskey = useCallback<ProbexAccountApi['signInWithPasskey']>(async (mode) => {
    assertChain();
    try {
      const circle = await loadCircle();
      const credential = mode === 'register' ? await circle.registerPasskey() : await circle.loginPasskey();
      const account = await circle.accountFromPasskey(credential);
      saveCredential(credential);
      return await finishSignIn(account, 'passkey');
    } catch (e) {
      if (isUserCancel(e)) return 'cancelled';
      throw e;
    }
  }, [finishSignIn]);

  const signInWithWallet = useCallback<ProbexAccountApi['signInWithWallet']>(async () => {
    assertChain();
    try {
      const [walletClient, circle] = await Promise.all([getWalletClient(wagmiConfig), loadCircle()]);
      const account = await circle.accountFromWallet(walletClient);
      return await finishSignIn(account, 'wallet');
    } catch (e) {
      if (isUserCancel(e)) return 'cancelled';
      throw e;
    }
  }, [wagmiConfig, finishSignIn]);

  const signOut = useCallback(async () => {
    dispatch({ type: 'SIGN_OUT' });
    clearCredential();
    hint.clear();
    setBalanceFor(null);
    await fetch('/api/account/session', { method: 'DELETE' }).catch(() => {});
  }, []);

  const send = useCallback<ProbexAccountApi['send']>(async (calls: AccountCall[]) => {
    assertChain();
    const result = await guardedSend(stateRef.current, calls, {
      send: async (...args) => (await loadCircle()).sendCalls(...args),
      isCancel: isUserCancel,
    });
    void refreshBalance();
    return result;
  }, [refreshBalance]);

  const ensureSession = useCallback<ProbexAccountApi['ensureSession']>(async () => {
    const account = stateRef.current.account;
    if (!account || stateRef.current.status !== 'signed-in') throw new Error('Sign in to continue.');
    try {
      const res = await fetch('/api/account/session');
      if (res.ok) {
        const body = await res.json() as { address?: string };
        if (sameAddress(body.address, account.address)) return 'ok';
      }
      await establishSession(account);
      return 'ok';
    } catch (e) {
      if (isUserCancel(e)) return 'cancelled';
      throw e;
    }
  }, []);

  const value = useMemo<ProbexAccountApi>(() => ({
    status: state.status, account: state.account, address, balance,
    signInWithPasskey, signInWithWallet, signOut, send, refreshBalance, ensureSession,
  }), [state, address, balance, signInWithPasskey, signInWithWallet, signOut, send, refreshBalance, ensureSession]);

  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}
