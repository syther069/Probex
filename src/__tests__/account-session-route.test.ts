import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const verifyMessage = vi.fn();
vi.mock('@/lib/contracts', () => ({ publicClient: { verifyMessage: (...a: unknown[]) => verifyMessage(...a) } }));
const sqlMock = vi.fn(async () => [{ count: 1 }]);
vi.mock('@/lib/db', () => ({ getSql: () => sqlMock }));

import { POST as nonce } from '@/app/api/account/nonce/route';
import { POST as createSession, GET as getSession, DELETE as deleteSession } from '@/app/api/account/session/route';
import { POST as upload } from '@/app/api/profile/upload/route';
import { buildSignInMessage, sessionCookieValue } from '@/lib/account-session';

const A = '0x1111111111111111111111111111111111111111';
const B = '0x2222222222222222222222222222222222222222';
const json = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ENABLE_PROBEX_ACCOUNTS', 'true');
  vi.stubEnv('ACCOUNT_SESSION_SECRET', 'x'.repeat(40));
  verifyMessage.mockReset();
  sqlMock.mockClear();
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('POST /api/account/nonce', () => {
  it('returns a message for a valid address', async () => {
    const res = await nonce(json('http://localhost/api/account/nonce', { address: A }));
    expect(res.status).toBe(200);
    const { message } = await res.json();
    expect(message).toContain(`Account: ${A}`);
  });
  it('400 for a bad address, 503 without secret, 404 with flag off', async () => {
    expect((await nonce(json('http://localhost/x', { address: 'nope' }))).status).toBe(400);
    vi.stubEnv('ACCOUNT_SESSION_SECRET', 'short');
    expect((await nonce(json('http://localhost/x', { address: A }))).status).toBe(503);
    vi.stubEnv('ACCOUNT_SESSION_SECRET', 'x'.repeat(40));
    vi.stubEnv('NEXT_PUBLIC_ENABLE_PROBEX_ACCOUNTS', 'false');
    expect((await nonce(json('http://localhost/x', { address: A }))).status).toBe(404);
  });
});

describe('/api/account/session', () => {
  it('201-free happy path: 204 and a probex_session cookie when the signature verifies', async () => {
    verifyMessage.mockResolvedValue(true);
    const message = buildSignInMessage(A, new Date());
    const res = await createSession(json('http://localhost/api/account/session', { address: A, message, signature: '0xabc' }));
    expect(res.status).toBe(204);
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toMatch(/^probex_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/Max-Age=2592000/);
    expect(cookie).not.toMatch(/Secure/i); // localhost
    expect(verifyMessage).toHaveBeenCalledWith({ address: A, message, signature: '0xabc' });
  });
  it('sets Secure off localhost', async () => {
    verifyMessage.mockResolvedValue(true);
    const message = buildSignInMessage(A, new Date());
    const res = await createSession(json('https://probex.example/api/account/session', { address: A, message, signature: '0xabc' }));
    expect(res.headers.get('set-cookie')).toMatch(/Secure/i);
  });
  it('401 when verifyMessage is false or throws (Review Focus 5: bad signer)', async () => {
    const message = buildSignInMessage(A, new Date());
    verifyMessage.mockResolvedValue(false);
    expect((await createSession(json('http://localhost/x', { address: A, message, signature: '0xabc' }))).status).toBe(401);
    verifyMessage.mockRejectedValue(new Error('rpc'));
    expect((await createSession(json('http://localhost/x', { address: A, message, signature: '0xabc' }))).status).toBe(401);
  });
  it('401 for expired message, address mismatch, edited message; never calls verify first (Focus 5)', async () => {
    verifyMessage.mockResolvedValue(true);
    const old = buildSignInMessage(A, new Date(Date.now() - 11 * 60_000));
    expect((await createSession(json('http://localhost/x', { address: A, message: old, signature: '0xabc' }))).status).toBe(401);
    const fresh = buildSignInMessage(A, new Date());
    expect((await createSession(json('http://localhost/x', { address: B, message: fresh, signature: '0xabc' }))).status).toBe(401);
    expect((await createSession(json('http://localhost/x', { address: A, message: fresh.replace(/Nonce: \w/, 'Nonce: z'), signature: '0xabc' }))).status).toBe(401);
    expect(verifyMessage).not.toHaveBeenCalled();
  });
  it('503 without secret', async () => {
    vi.stubEnv('ACCOUNT_SESSION_SECRET', '');
    expect((await createSession(json('http://localhost/x', { address: A, message: 'm', signature: '0x1' }))).status).toBe(503);
  });
  it('GET returns the cookie address or 401; DELETE clears', async () => {
    const c = sessionCookieValue(A, new Date());
    const ok = await getSession(new Request('http://localhost/x', { headers: { cookie: `a=b; probex_session=${c}` } }));
    expect(ok.status).toBe(200);
    expect(((await ok.json()).address as string).toLowerCase()).toBe(A);
    expect((await getSession(new Request('http://localhost/x'))).status).toBe(401);
    const del = await deleteSession(new Request('http://localhost/x', { method: 'DELETE' }));
    expect(del.status).toBe(204);
    expect(del.headers.get('set-cookie')).toMatch(/probex_session=;.*Max-Age=0/i);
  });
});

describe('profile upload', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const req = (headers: Record<string, string>) => {
    const fd = new FormData();
    fd.append('image', new File([PNG], 'a.png', { type: 'image/png' }));
    return new Request('http://localhost/api/profile/upload', {
      method: 'POST', body: fd, headers: { 'content-length': '500', ...headers },
    });
  };
  beforeEach(() => {
    vi.stubEnv('IMGBB_API_KEY', 'k');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: { url: 'u', display_url: 'd' } }))));
  });

  it('401 without a cookie even with a wallet header', async () => {
    const res = await upload(req({ 'x-wallet-address': A }));
    expect(res.status).toBe(401);
  });
  it('uses the cookie address, ignores a different x-wallet-address, needs no signature (Focus 4)', async () => {
    const c = sessionCookieValue(A, new Date());
    const res = await upload(req({ cookie: `probex_session=${c}`, 'x-wallet-address': B }));
    expect(res.status).toBe(200);
    const values = sqlMock.mock.calls[0].slice(1);
    expect(values.map(String).some((v) => v.toLowerCase() === A)).toBe(true);
    expect(values.map(String).some((v) => v.toLowerCase() === B)).toBe(false);
  });
  it('works the same for a signed-in wallet while accounts are off, with no signature per photo', async () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_PROBEX_ACCOUNTS', 'false');
    const c = sessionCookieValue(A, new Date());
    expect((await upload(req({ cookie: `probex_session=${c}` }))).status).toBe(200);
    expect((await upload(req({ 'x-wallet-address': A, 'x-upload-signature': '0x1' }))).status).toBe(401);
  });
});
