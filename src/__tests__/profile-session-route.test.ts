import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const verifyMessage = vi.fn();
vi.mock('@/lib/contracts', () => ({ publicClient: { verifyMessage: (...a: unknown[]) => verifyMessage(...a) } }));

import { GET, POST } from '@/app/api/profile/session/route';
import { GET as accountSession } from '@/app/api/account/session/route';
import { buildSignInMessage, checkSignInMessage, sessionCookieValue, SESSION_MAX_AGE_SECONDS } from '@/lib/account-session';

const A = '0x1111111111111111111111111111111111111111' as const;
const B = '0x2222222222222222222222222222222222222222' as const;
const URL_BASE = 'http://localhost/api/profile/session';
const ask = (address: string, cookie?: string) => GET(new Request(`${URL_BASE}?address=${address}`, { headers: cookie ? { cookie: `probex_session=${cookie}` } : {} }));
const send = (body: unknown, url = URL_BASE) => POST(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));

beforeEach(() => {
  // Probex accounts are off, as in production: the connected wallet is the user.
  vi.stubEnv('NEXT_PUBLIC_ENABLE_PROBEX_ACCOUNTS', 'false');
  vi.stubEnv('ACCOUNT_SESSION_SECRET', 'x'.repeat(40));
  verifyMessage.mockReset().mockResolvedValue(true);
});
afterEach(() => vi.unstubAllEnvs());

describe('the wallet sign-in message', () => {
  it('says in plain words that it is free, and what it is for', () => {
    const message = buildSignInMessage(A, new Date(), { wallet: true });
    expect(message).toMatch(/^Sign in to Probex\n\n/);
    expect(message).toMatch(/free/i);
    expect(message).toMatch(/not a transaction/i);
    expect(message).toMatch(/no gas/i);
    expect(message).toMatch(/30 days/);
    expect(message).toContain(`Account: ${A}`);
  });

  it('is accepted for its own address only, and never when a word is changed', () => {
    const now = new Date();
    const message = buildSignInMessage(A, now, { wallet: true });
    expect(checkSignInMessage(message, A, now)).toEqual({ ok: true });
    expect(checkSignInMessage(message, B, now).ok).toBe(false);
    expect(checkSignInMessage(message.replace('free', 'paid'), A, now).ok).toBe(false);
    expect(checkSignInMessage(message.replace(A, B), B, now).ok).toBe(false);
    expect(checkSignInMessage(message, A, new Date(now.getTime() + 11 * 60_000)).ok).toBe(false);
  });
});

describe('GET /api/profile/session', () => {
  it('gives a message to sign when there is no session', async () => {
    const res = await ask(A);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await res.json();
    expect(body.signedIn).toBe(false);
    expect(checkSignInMessage(body.message, A, new Date())).toEqual({ ok: true });
  });

  it('asks for nothing when the session belongs to this wallet', async () => {
    expect(await (await ask(A, sessionCookieValue(A, new Date()))).json()).toEqual({ signedIn: true });
  });

  it('does not accept a foreign, forged or expired session', async () => {
    const own = sessionCookieValue(A, new Date());
    const forged = own.replace(/.$/, (c) => (c === '0' ? '1' : '0'));
    const expired = sessionCookieValue(A, new Date(Date.now() - (SESSION_MAX_AGE_SECONDS + 1) * 1000));
    for (const [address, cookie] of [[B, own], [A, forged], [A, expired], [B, own.replace(A, B)]] as const) {
      expect((await (await ask(address, cookie)).json()).signedIn).toBe(false);
    }
  });

  it('stays off without a secret, so no wallet is ever asked', async () => {
    vi.stubEnv('ACCOUNT_SESSION_SECRET', 'short');
    expect((await ask(A)).status).toBe(503);
  });

  it('refuses a bad address', async () => {
    expect((await ask('nope')).status).toBe(400);
  });
});

describe('POST /api/profile/session', () => {
  it('sets a 30 day, http-only, same-site cookie bound to the address', async () => {
    const message = buildSignInMessage(A, new Date(), { wallet: true });
    const res = await send({ address: A, message, signature: '0xabc' }, 'https://probex.example/api/profile/session');
    expect(res.status).toBe(204);
    const cookie = res.headers.get('set-cookie')!;
    for (const part of [/^probex_session=0x1111/, /HttpOnly/, /SameSite=Lax/, /Secure/, /Path=\//, /Max-Age=2592000/]) expect(cookie).toMatch(part);
    expect(verifyMessage).toHaveBeenCalledWith({ address: A, message, signature: '0xabc' });
  });

  it('refuses a wrong signer, an old message and a message for another wallet', async () => {
    const message = buildSignInMessage(A, new Date(), { wallet: true });
    expect((await send({ address: B, message, signature: '0xabc' })).status).toBe(401);
    expect((await send({ address: A, message: buildSignInMessage(A, new Date(Date.now() - 11 * 60_000), { wallet: true }), signature: '0xabc' })).status).toBe(401);
    expect(verifyMessage).not.toHaveBeenCalled();
    verifyMessage.mockResolvedValue(false);
    const wrong = await send({ address: A, message, signature: '0xabc' });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('set-cookie')).toBeNull();
    verifyMessage.mockRejectedValue(new Error('rpc'));
    expect((await send({ address: A, message, signature: '0xabc' })).status).toBe(401);
  });

  it('refuses a malformed body and stays off without a secret', async () => {
    expect((await send(null)).status).toBe(400);
    expect((await send({ address: A, message: 'm', signature: 'not hex' })).status).toBe(400);
    vi.stubEnv('ACCOUNT_SESSION_SECRET', '');
    expect((await send({ address: A, message: 'm', signature: '0x1' })).status).toBe(503);
  });

  it('leaves the account routes off while Probex accounts are off', async () => {
    expect((await accountSession(new Request('http://localhost/api/account/session'))).status).toBe(404);
  });
});
