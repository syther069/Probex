import type { Hex } from 'viem';

/**
 * The saved passkey credential, kept apart from `circle.ts` so the app can check for a returning passkey user at
 * page load without downloading the Circle SDK.
 */

/** Public WebAuthn data only (no secret); safe to keep in localStorage. */
export type PasskeyCredential = { id: string; publicKey: Hex } & Record<string, unknown>;

const CREDENTIAL_KEY = 'probex.passkey';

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
