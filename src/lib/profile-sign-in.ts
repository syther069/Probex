/**
 * The one free signature that proves a connected wallet is the user's. After it, a cookie keeps the wallet signed in for 30
 * days, and saving the profile, the photo or a setting never opens the wallet. Browser code.
 */
import type { Address, Hex } from 'viem';
import type { Config } from 'wagmi';
import { watchConnection } from 'wagmi/actions';
import { isUserCancel } from './user-cancel';

/** `off`: the server has no sign-in set up, so the wallet was never opened. */
export type SignInResult = 'ok' | 'cancelled' | 'off' | 'failed';

const declinedKey = (address: Address) => `probex.profile.declined:${address.toLowerCase()}`;
const declined = (address: Address) => { try { return localStorage.getItem(declinedKey(address)) !== null; } catch { return false; } };
function setDeclined(address: Address, value: boolean) {
  try {
    if (value) localStorage.setItem(declinedKey(address), '1');
    else localStorage.removeItem(declinedKey(address));
  } catch { /* storage unavailable */ }
}

async function attempt(address: Address, sign: (message: string) => Promise<Hex>): Promise<SignInResult> {
  try {
    const asked = await fetch(`/api/profile/session?address=${address}`, { cache: 'no-store' });
    if (asked.status === 503) return 'off';
    if (!asked.ok) return 'failed';
    const { signedIn, message } = await asked.json() as { signedIn: boolean; message?: string };
    if (signedIn) return 'ok';
    if (!message) return 'failed';
    const signature = await sign(message);
    const saved = await fetch('/api/profile/session', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, message, signature }),
    });
    if (!saved.ok) return 'failed';
    setDeclined(address, false);
    return 'ok';
  } catch (error) {
    if (!isUserCancel(error)) return 'failed';
    setDeclined(address, true);
    return 'cancelled';
  }
}

const running = new Map<string, Promise<SignInResult>>();

/** `auto`: the site asks by itself, so a wallet that declined before is left alone. One prompt at a time per wallet. */
export function signInToProfile(address: Address, sign: (message: string) => Promise<Hex>, { auto = false } = {}): Promise<SignInResult> {
  const key = address.toLowerCase();
  const current = running.get(key);
  if (current) return current;
  if (auto && declined(address)) return Promise.resolve('cancelled');
  const run = attempt(address, sign).finally(() => running.delete(key));
  running.set(key, run);
  return run;
}

/**
 * Calls back when the user connects a wallet or switches to another one. A page load that only restores the wallet is neither.
 * It listens to wagmi itself, because restoring can be over before React draws once. While restoring, wagmi first sets the
 * address and then `connected`; a wallet the user connects gets both in one step. So a changed address is what tells them apart.
 */
export function onNewWallet(config: Config, tell: (address: Address) => void): () => void {
  return watchConnection(config, {
    onChange(now, before) {
      if (now.status === 'connected' && before.address?.toLowerCase() !== now.address.toLowerCase()) tell(now.address);
    },
  });
}
