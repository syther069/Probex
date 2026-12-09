import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildSignInMessage,
  checkSignInMessage,
  readSessionAddress,
  sessionCookieValue,
} from '@/lib/account-session';

const A = '0x1111111111111111111111111111111111111111' as const;
const B = '0x2222222222222222222222222222222222222222' as const;
const T = new Date('2026-12-09T12:00:00.000Z');
const min = (n: number) => new Date(T.getTime() + n * 60_000);

beforeEach(() => vi.stubEnv('ACCOUNT_SESSION_SECRET', 'x'.repeat(40)));
afterEach(() => vi.unstubAllEnvs());

describe('sign-in message', () => {
  it('has the contracted shape', () => {
    const m = buildSignInMessage(A, T);
    expect(m).toMatch(/^Sign in to Probex\n\nAccount: 0x1111/);
    expect(m).toMatch(/\nNonce: [0-9a-f]{32}\n/);
    expect(m).toContain('Issued: 2026-12-09T12:00:00.000Z');
    expect(m).toContain('Expires: 2026-12-09T12:10:00.000Z');
    expect(m).toContain('\nChain: 5042002\n');
    expect(m).toMatch(/\nToken: [0-9a-f]{64}$/);
  });

  it('is ok at +9 min and fails at +11 min', () => {
    const m = buildSignInMessage(A, T);
    expect(checkSignInMessage(m, A, min(9))).toEqual({ ok: true });
    expect(checkSignInMessage(m, A, min(11)).ok).toBe(false);
  });

  it('fails when address or nonce is edited, or the address differs', () => {
    const m = buildSignInMessage(A, T);
    expect(checkSignInMessage(m.replace(A, B), B, min(1)).ok).toBe(false);
    expect(checkSignInMessage(m, B, min(1)).ok).toBe(false);
    const nonce = /Nonce: ([0-9a-f]{32})/.exec(m)![1];
    expect(checkSignInMessage(m.replace(nonce, '0'.repeat(32)), A, min(1)).ok).toBe(false);
  });

  it('fails when the expiry is extended or text is appended', () => {
    const m = buildSignInMessage(A, T);
    expect(checkSignInMessage(m.replace('12:10:00', '23:10:00'), A, min(30)).ok).toBe(false);
    expect(checkSignInMessage(`${m}\nextra`, A, min(1)).ok).toBe(false);
  });

  it('fails under a different secret', () => {
    const m = buildSignInMessage(A, T);
    vi.stubEnv('ACCOUNT_SESSION_SECRET', 'y'.repeat(40));
    expect(checkSignInMessage(m, A, min(1)).ok).toBe(false);
  });

  it('throws without a usable secret', () => {
    vi.stubEnv('ACCOUNT_SESSION_SECRET', 'short');
    expect(() => buildSignInMessage(A, T)).toThrow();
  });
});

describe('session cookie', () => {
  it('returns the address for a fresh cookie, case-insensitive input', () => {
    const c = sessionCookieValue(A, T);
    expect(readSessionAddress(c, min(60))?.toLowerCase()).toBe(A);
  });

  it('returns null for tampered, swapped-address, expired and missing cookies', () => {
    const c = sessionCookieValue(A, T);
    const [addr, exp, mac] = c.split('.');
    expect(readSessionAddress(`${addr}.${exp}.${'0'.repeat(mac.length)}`, T)).toBeNull();
    expect(readSessionAddress(`${B}.${exp}.${mac}`, T)).toBeNull();
    expect(readSessionAddress(`${addr}.${Number(exp) + 1}.${mac}`, T)).toBeNull();
    expect(readSessionAddress(c, new Date(T.getTime() + 30 * 86_400_000 + 1000))).toBeNull();
    expect(readSessionAddress(undefined, T)).toBeNull();
    expect(readSessionAddress('garbage', T)).toBeNull();
  });

  it('returns null without a usable secret', () => {
    const c = sessionCookieValue(A, T);
    vi.stubEnv('ACCOUNT_SESSION_SECRET', '');
    expect(readSessionAddress(c, T)).toBeNull();
  });
});
