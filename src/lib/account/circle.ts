import { createPublicClient, type Address, type Hex, type WalletClient } from 'viem';
import { arcTestnet } from 'viem/chains';
import { createBundlerClient, toWebAuthnAccount } from 'viem/account-abstraction';
import {
  WebAuthnMode, getUserOperationGasPrice, toCircleSmartAccount, toModularTransport, toPasskeyTransport,
  toWebAuthnCredential, walletClientToLocalAccount,
} from '@circle-fin/modular-wallets-core';
import { CIRCLE_CLIENT_KEY, CIRCLE_CLIENT_URL } from './config';
import type { AccountCall } from './calls';

/**
 * The only file that imports the Circle SDK. The SDK pins its own nested viem (2.55.11), so values that cross the
 * boundary are cast here and nowhere else. Bundler and passkey calls go through Circle's transport; balances and
 * quotes use the project RPC elsewhere (viem's built-in arcTestnet RPC does not answer).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

export type ProbexSmartAccount = {
  address: Address;
  owner: 'passkey' | 'wallet';
  ownerAddress: Address | null;
  /** The SDK account object; opaque to the app. */
  handle: unknown;
};
export type CallResult = {
  userOpHash: Hex;
  txHash: Hex | null;
  status: 'success' | 'reverted' | 'pending';
  /** Actual network fee in the 6-decimal USDC view. */
  feeUsdc: bigint | null;
};
/** Public WebAuthn data only (no secret); safe to keep in localStorage. */
export type PasskeyCredential = { id: string; publicKey: Hex } & Record<string, unknown>;

const DEFAULT_WAIT_MS = 60_000;
const CREDENTIAL_KEY = 'probex.passkey';

const modularTransport = () => toModularTransport(`${CIRCLE_CLIENT_URL}/arcTestnet`, CIRCLE_CLIENT_KEY) as any;
const circleClient = () => createPublicClient({ chain: arcTestnet, transport: modularTransport() }) as any;
const bundler = () => createBundlerClient({ chain: arcTestnet, transport: modularTransport() }) as any;

const randomHex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

async function passkey(mode: 'register' | 'login'): Promise<PasskeyCredential> {
  return (await toWebAuthnCredential({
    transport: toPasskeyTransport(CIRCLE_CLIENT_URL, CIRCLE_CLIENT_KEY),
    mode: mode === 'register' ? WebAuthnMode.Register : WebAuthnMode.Login,
    ...(mode === 'register' ? { username: `probex-${randomHex(6)}` } : {}),
  } as any)) as unknown as PasskeyCredential;
}
export const registerPasskey = () => passkey('register');
export const loginPasskey = () => passkey('login');

export function saveCredential(c: PasskeyCredential): void {
  try { localStorage.setItem(CREDENTIAL_KEY, JSON.stringify(c)); } catch { /* storage unavailable */ }
}
export function loadCredential(): PasskeyCredential | null {
  try {
    const raw = localStorage.getItem(CREDENTIAL_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed.id === 'string' && typeof parsed.publicKey === 'string' ? parsed : null;
  } catch { return null; }
}
export function clearCredential(): void {
  try { localStorage.removeItem(CREDENTIAL_KEY); } catch { /* storage unavailable */ }
}

export async function accountFromPasskey(c: PasskeyCredential): Promise<ProbexSmartAccount> {
  const handle = await toCircleSmartAccount({
    client: circleClient(),
    owner: toWebAuthnAccount({ credential: c as any }) as any,
  });
  return { address: handle.address as Address, owner: 'passkey', ownerAddress: null, handle };
}

export async function accountFromWallet(walletClient: WalletClient): Promise<ProbexSmartAccount> {
  const owner = walletClientToLocalAccount(walletClient as any);
  const handle = await toCircleSmartAccount({ client: circleClient(), owner });
  return { address: handle.address as Address, owner: 'wallet', ownerAddress: owner.address as Address, handle };
}

const toFeeUsdc = (actualGasCost: bigint | undefined) => (actualGasCost === undefined ? null : actualGasCost / 10n ** 12n);

function fromReceipt(userOpHash: Hex, r: { success: boolean; actualGasCost?: bigint; receipt: { transactionHash: Hex } }): CallResult {
  return {
    userOpHash,
    txHash: r.receipt.transactionHash,
    status: r.success ? 'success' : 'reverted',
    feeUsdc: toFeeUsdc(r.actualGasCost),
  };
}

const pending = (userOpHash: Hex): CallResult => ({ userOpHash, txHash: null, status: 'pending', feeUsdc: null });

/**
 * Sends one user operation; the account pays its own fee (no paymaster). Waits up to `waitMs` (default 60 s) and then
 * returns `pending` with the user-operation hash so the caller can keep checking with `checkUserOp`.
 */
export async function sendCalls(a: ProbexSmartAccount, calls: AccountCall[], opts: { waitMs?: number } = {}): Promise<CallResult> {
  const b = bundler();
  const prices = await getUserOperationGasPrice(circleClient()).catch(() => null) as any;
  const fees = prices?.standard ?? prices?.medium ?? prices?.low;
  const userOpHash = (await b.sendUserOperation({
    account: a.handle,
    calls,
    ...(fees ? { maxFeePerGas: BigInt(fees.maxFeePerGas), maxPriorityFeePerGas: BigInt(fees.maxPriorityFeePerGas) } : {}),
  })) as Hex;
  try {
    const r = await b.waitForUserOperationReceipt({ hash: userOpHash, timeout: opts.waitMs ?? DEFAULT_WAIT_MS });
    return fromReceipt(userOpHash, r);
  } catch (e) {
    if ((e as { name?: string })?.name === 'WaitForUserOperationReceiptTimeoutError') return pending(userOpHash);
    throw e;
  }
}

/** Looks up a user operation that was `pending`. */
export async function checkUserOp(userOpHash: Hex): Promise<CallResult> {
  try {
    const r = await bundler().getUserOperationReceipt({ hash: userOpHash });
    return fromReceipt(userOpHash, r);
  } catch (e) {
    if ((e as { name?: string })?.name === 'UserOperationReceiptNotFoundError') return pending(userOpHash);
    throw e;
  }
}

export async function signMessage(a: ProbexSmartAccount, message: string): Promise<Hex> {
  return (await (a.handle as any).signMessage({ message })) as Hex;
}

/** True when the user dismissed the passkey or wallet prompt (a quiet "Cancelled", not an error). */
export function isUserCancel(e: unknown): boolean {
  const seen = new Set<unknown>();
  let cur: unknown = e;
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    const x = cur as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };
    if (x.name === 'NotAllowedError' || x.name === 'UserRejectedRequestError' || x.code === 4001) return true;
    if (typeof x.message === 'string' && /user (rejected|denied|cancel)/i.test(x.message)) return true;
    cur = x.cause;
  }
  return false;
}
