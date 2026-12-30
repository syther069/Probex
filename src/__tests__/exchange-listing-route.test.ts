import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryAdminStore } from './helpers/admin-console';

/** The console hands the owner's signed request on. The passkey session opens the door, and the exchange server checks the signature. */
const ORIGIN = 'https://probex.test';
const h = vi.hoisted(() => ({ store: null as unknown, ask: vi.fn(), open: true }));
vi.mock('@/lib/admin/store', async (original) => ({ ...(await original<object>()), sqlAdminStore: () => h.store }));
vi.mock('@/lib/exchange/server', async (original) => ({ ...(await original<object>()), askExchange: h.ask, exchangeUrl: () => (h.open ? 'http://127.0.0.1:8797' : null) }));
import { GET, POST } from '@/app/probex-console-internal/exchange/[step]/route';
import { ADMIN_COOKIE, createSession } from '@/lib/admin/session';
import { ExchangeUnavailable } from '@/lib/exchange/server';
import { NextRequest } from 'next/server';

const ID = `0x${'ab'.repeat(32)}`;
let token = '';
const call = (step: string, body: unknown, { cookie = token, origin = ORIGIN }: { cookie?: string; origin?: string } = {}) => POST(
  new NextRequest(`${ORIGIN}/x/exchange/${step}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { origin, cookie: `${ADMIN_COOKIE}=${cookie}` } }), { params: Promise.resolve({ step }) });

beforeEach(async () => {
  const mem = memoryAdminStore(); h.store = mem.store; h.open = true; h.ask.mockReset().mockResolvedValue({ status: 201, json: { id: ID } });
  for (const [k, v] of Object.entries({ ADMIN_CONSOLE_PATH: 'owner-console-0123456789', ADMIN_RP_ID: 'probex.test', SITE_URL: ORIGIN, DATABASE_URL_ACCOUNTS: 'postgres://accounts.example/db' })) vi.stubEnv(k, v);
  token = (await createSession(mem.store, 'pk1', new Date())).token;
});
afterEach(() => vi.unstubAllEnvs());

describe('the request of the owner', () => {
  it('goes on as it was signed, and the answer comes back', async () => {
    const add = { market: { question: 'Q' }, wallet: '0x1', validUntil: 1, signature: '0x2' };
    const r = await call('add', add); expect([r.status, await r.json(), r.headers.get('cache-control')]).toEqual([201, { id: ID }, 'no-store']);
    expect(h.ask).toHaveBeenLastCalledWith('markets', JSON.stringify(add));
    h.ask.mockResolvedValueOnce({ status: 409, json: { error: 'has_matches' } });
    const hide = await call('hide', { id: ID, wallet: '0x1', validUntil: 1, signature: '0x2' }); expect([hide.status, await hide.json()]).toEqual([409, { error: 'has_matches' }]);
    expect(h.ask).toHaveBeenLastCalledWith(`markets/${ID}/hide`, JSON.stringify({ wallet: '0x1', validUntil: 1, signature: '0x2' }));
  });
  it('is a plain 404 without a session, from another site, for another step, and while the exchange is closed', async () => {
    const refused = [await call('add', {}, { cookie: 'x' }), await call('add', {}, { origin: 'https://evil.test' }), await call('propose', {}), await call('hide', { id: '../orders' }), GET()];
    h.open = false; refused.push(await call('add', {}));
    for (const r of refused) expect(r.status).toBe(404);
    expect(h.ask).not.toHaveBeenCalled();
  });
  it('is refused when it is no object or far too long, and says when the server does not answer', async () => {
    expect((await call('add', 'x')).status).toBe(400); expect((await call('add', '[1]')).status).toBe(400);
    expect((await call('add', { x: 'y'.repeat(70_000) })).status).toBe(413); expect(h.ask).not.toHaveBeenCalled();
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.ask.mockRejectedValueOnce(new ExchangeUnavailable('TimeoutError')); const r = await call('add', {});
    expect([r.status, await r.json()]).toEqual([503, { error: 'exchange_unavailable' }]); quiet.mockRestore();
  });
});
