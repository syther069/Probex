import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Address, Hex } from 'viem';

const h = vi.hoisted(() => ({
  sendUserOperation: vi.fn(),
  waitForUserOperationReceipt: vi.fn(),
  getUserOperationReceipt: vi.fn(),
  toWebAuthnCredential: vi.fn(),
}));

vi.mock('viem', async (orig) => ({ ...(await orig<typeof import('viem')>()), createPublicClient: vi.fn(() => ({})) }));
vi.mock('viem/account-abstraction', () => ({
  createBundlerClient: vi.fn(() => ({
    sendUserOperation: h.sendUserOperation,
    waitForUserOperationReceipt: h.waitForUserOperationReceipt,
    getUserOperationReceipt: h.getUserOperationReceipt,
  })),
  toWebAuthnAccount: vi.fn(({ credential }: { credential: { id: string } }) => ({ address: `0x${credential.id.padStart(40, '0')}` })),
}));
vi.mock('@circle-fin/modular-wallets-core', () => ({
  WebAuthnMode: { Register: 'register', Login: 'login' },
  toModularTransport: vi.fn(() => ({})),
  toPasskeyTransport: vi.fn(() => ({})),
  toWebAuthnCredential: h.toWebAuthnCredential,
  getUserOperationGasPrice: vi.fn(async () => ({ standard: { maxFeePerGas: '0x10', maxPriorityFeePerGas: '0x2' } })),
  walletClientToLocalAccount: vi.fn((w: { account: { address: Address } }) => ({ address: w.account.address })),
  // The account address is derived from the owner address, so the same owner always gives the same account.
  toCircleSmartAccount: vi.fn(async ({ owner }: { owner: { address: Address } }) => ({
    address: `0x${owner.address.slice(2).split('').reverse().join('')}` as Address,
  })),
}));

import {
  accountFromPasskey, accountFromWallet, checkUserOp, clearCredential, isUserCancel, loadCredential,
  registerPasskey, saveCredential, sendCalls, signMessage,
} from '@/lib/account/circle';

const OWNER = '0x1111111111111111111111111111111111111111' as Address;
const wallet = { account: { address: OWNER } } as never;
const call = { to: '0x2222222222222222222222222222222222222222' as Address, data: '0xdeadbeef' as Hex };

beforeEach(() => {
  vi.clearAllMocks();
  h.toWebAuthnCredential.mockImplementation(async (p: { username?: string }) => ({ id: 'abc', publicKey: '0x04', username: p.username }));
});

describe('circle wrapper', () => {
  it('same wallet gives the same account address', async () => {
    const a = await accountFromWallet(wallet);
    const b = await accountFromWallet(wallet);
    expect(a.address).toBe(b.address);
    expect(a.owner).toBe('wallet');
    expect(a.ownerAddress).toBe(OWNER);
  });

  it('passkey account has no owner address', async () => {
    const a = await accountFromPasskey({ id: 'abc', publicKey: '0x04' });
    expect(a.owner).toBe('passkey');
    expect(a.ownerAddress).toBeNull();
  });

  it('sendCalls passes calls through and converts the fee to 6 decimals', async () => {
    const a = await accountFromWallet(wallet);
    h.sendUserOperation.mockResolvedValue('0xaa');
    h.waitForUserOperationReceipt.mockResolvedValue({ success: true, actualGasCost: 3_551_000_000_000_000n, receipt: { transactionHash: '0xbb' } });
    const r = await sendCalls(a, [call]);
    expect(h.sendUserOperation.mock.calls[0][0].calls).toEqual([call]);
    expect(r).toEqual({ userOpHash: '0xaa', txHash: '0xbb', status: 'success', feeUsdc: 3551n });
  });

  it('reports a reverted op', async () => {
    const a = await accountFromWallet(wallet);
    h.sendUserOperation.mockResolvedValue('0xaa');
    h.waitForUserOperationReceipt.mockResolvedValue({ success: false, actualGasCost: 1_000_000_000_000n, receipt: { transactionHash: '0xbb' } });
    expect((await sendCalls(a, [call])).status).toBe('reverted');
  });

  it('a wait timeout returns pending with the op hash', async () => {
    const a = await accountFromWallet(wallet);
    h.sendUserOperation.mockResolvedValue('0xaa');
    const err = Object.assign(new Error('timeout'), { name: 'WaitForUserOperationReceiptTimeoutError' });
    h.waitForUserOperationReceipt.mockRejectedValue(err);
    expect(await sendCalls(a, [call], { waitMs: 5 })).toEqual({ userOpHash: '0xaa', txHash: null, status: 'pending', feeUsdc: null });
  });

  it('a failure to send is not swallowed', async () => {
    const a = await accountFromWallet(wallet);
    h.sendUserOperation.mockRejectedValue(new Error('boom'));
    await expect(sendCalls(a, [call])).rejects.toThrow('boom');
  });

  it('checkUserOp: pending when not found, success when mined', async () => {
    h.getUserOperationReceipt.mockRejectedValueOnce(Object.assign(new Error('nf'), { name: 'UserOperationReceiptNotFoundError' }));
    expect((await checkUserOp('0xaa')).status).toBe('pending');
    h.getUserOperationReceipt.mockResolvedValueOnce({ success: true, actualGasCost: 2_000_000_000_000n, receipt: { transactionHash: '0xbb' } });
    expect(await checkUserOp('0xaa')).toMatchObject({ status: 'success', feeUsdc: 2n, txHash: '0xbb' });
  });

  it('signMessage signs with the account', async () => {
    const sign = vi.fn(async () => '0xsig');
    const out = await signMessage({ address: OWNER, owner: 'wallet', ownerAddress: OWNER, handle: { signMessage: sign } }, 'hi');
    expect(out).toBe('0xsig');
    expect(sign).toHaveBeenCalledWith({ message: 'hi' });
  });

  it('isUserCancel', () => {
    expect(isUserCancel({ name: 'NotAllowedError' })).toBe(true);
    expect(isUserCancel({ code: 4001 })).toBe(true);
    expect(isUserCancel({ name: 'UserRejectedRequestError' })).toBe(true);
    expect(isUserCancel({ cause: { code: 4001 } })).toBe(true);
    expect(isUserCancel(new Error('x'))).toBe(false);
    expect(isUserCancel(null)).toBe(false);
  });

  it('registerPasskey uses a random probex- username', async () => {
    await registerPasskey();
    await registerPasskey();
    const names = h.toWebAuthnCredential.mock.calls.map((c) => c[0].username as string);
    for (const n of names) expect(n).toMatch(/^probex-[0-9a-f]{12}$/);
    expect(names[0]).not.toBe(names[1]);
  });

  it('credential storage round-trips and clears', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    expect(loadCredential()).toBeNull();
    saveCredential({ id: 'abc', publicKey: '0x04' });
    expect(store.has('probex.passkey')).toBe(true);
    expect(loadCredential()).toEqual({ id: 'abc', publicKey: '0x04' });
    clearCredential();
    expect(loadCredential()).toBeNull();
    vi.unstubAllGlobals();
  });
});
