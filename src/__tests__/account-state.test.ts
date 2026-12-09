import { describe, expect, it, vi } from 'vitest';
import type { Address } from 'viem';
import type { CallResult, ProbexSmartAccount } from '@/lib/account/circle';
import { guardedSend, initialState, reducer, type AccountState } from '@/lib/account/state';

const ADDR = '0x00000000000000000000000000000000000000aa' as Address;
const walletAccount: ProbexSmartAccount = { address: ADDR, owner: 'wallet', ownerAddress: '0x00000000000000000000000000000000000000bb', handle: {} };
const passkeyAccount: ProbexSmartAccount = { address: ADDR, owner: 'passkey', ownerAddress: null, handle: {} };
const signedIn = (account: ProbexSmartAccount): AccountState => reducer(initialState, { type: 'SIGNED_IN', account });
const ok: CallResult = { userOpHash: '0x01', txHash: '0x02', status: 'success', feeUsdc: 3551n };
const calls = [{ to: ADDR, data: '0x' as const }];

describe('account reducer', () => {
  it('starts signed out', () => expect(initialState).toMatchObject({ status: 'signed-out', account: null }));
  it('RESTORE_START then SIGNED_IN', () => {
    const s = reducer(initialState, { type: 'RESTORE_START' });
    expect(s.status).toBe('restoring');
    expect(reducer(s, { type: 'SIGNED_IN', account: passkeyAccount })).toMatchObject({ status: 'signed-in', account: passkeyAccount });
  });
  it('wallet disconnect goes read-only and keeps the account; reconnect restores signed-in', () => {
    const ro = reducer(signedIn(walletAccount), { type: 'WALLET_DISCONNECTED' });
    expect(ro).toMatchObject({ status: 'read-only', account: walletAccount });
    expect(reducer(ro, { type: 'WALLET_RECONNECTED' }).status).toBe('signed-in');
  });
  it('wallet events do not affect a passkey account', () => {
    const s = signedIn(passkeyAccount);
    expect(reducer(s, { type: 'WALLET_DISCONNECTED' })).toBe(s);
    expect(reducer(s, { type: 'WALLET_SWITCHED' })).toBe(s);
  });
  it('WALLET_SWITCHED clears the wallet account', () => {
    expect(reducer(signedIn(walletAccount), { type: 'WALLET_SWITCHED' })).toMatchObject({ status: 'signed-out', account: null });
    const ro = reducer(signedIn(walletAccount), { type: 'WALLET_DISCONNECTED' });
    expect(reducer(ro, { type: 'WALLET_SWITCHED' })).toMatchObject({ status: 'signed-out', account: null });
  });
  it('WALLET_RECONNECTED is ignored unless read-only', () => {
    const s = signedIn(walletAccount);
    expect(reducer(s, { type: 'WALLET_RECONNECTED' })).toBe(s);
    expect(reducer(initialState, { type: 'WALLET_RECONNECTED' })).toBe(initialState);
  });
  it('SIGN_OUT clears everything', () => {
    expect(reducer(signedIn(passkeyAccount), { type: 'SIGN_OUT' })).toEqual(initialState);
  });
});

describe('guardedSend', () => {
  const deps = () => ({ send: vi.fn(async () => ok), isCancel: (e: unknown) => (e as { code?: number })?.code === 4001 });

  it('refuses in read-only without calling the wrapper', async () => {
    const d = deps();
    const ro = reducer(signedIn(walletAccount), { type: 'WALLET_DISCONNECTED' });
    await expect(guardedSend(ro, calls, d)).rejects.toThrow(/reconnect/i);
    expect(d.send).not.toHaveBeenCalled();
  });
  it('refuses when signed out', async () => {
    const d = deps();
    await expect(guardedSend(initialState, calls, d)).rejects.toThrow();
    expect(d.send).not.toHaveBeenCalled();
  });
  it('sends for a signed-in account', async () => {
    const d = deps();
    expect(await guardedSend(signedIn(passkeyAccount), calls, d)).toBe(ok);
    expect(d.send).toHaveBeenCalledWith(passkeyAccount, calls);
  });
  it('a cancelled prompt returns "cancelled"', async () => {
    const d = { send: vi.fn(async () => { throw { code: 4001 }; }), isCancel: (e: unknown) => (e as { code?: number })?.code === 4001 };
    expect(await guardedSend(signedIn(walletAccount), calls, d)).toBe('cancelled');
  });
  it('other failures propagate', async () => {
    const d = { send: vi.fn(async () => { throw new Error('boom'); }), isCancel: () => false };
    await expect(guardedSend(signedIn(walletAccount), calls, d)).rejects.toThrow('boom');
  });
});
