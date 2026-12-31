import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Mainnet plan PR 9: the console's action route end to end, with a real software passkey. Only the databases and the
// action itself are stand-ins.
const SLUG = 'owner-console-0123456789';
const ORIGIN = 'https://probex.test';
const DB = 'postgres://testnet.example/db';
const m = vi.hoisted(() => ({
  admin: null as unknown, actions: null as unknown, ready: true, audit: vi.fn(), run: vi.fn(), prepare: vi.fn(), catchUp: vi.fn(), refresh: vi.fn(), target: {} as object | null,
}));

vi.mock('@/lib/admin/store', async (original) => ({ ...(await original<object>()), sqlAdminStore: () => m.admin }));
vi.mock('@/lib/admin/action-store', () => ({ sqlActionStore: () => m.actions, actionTablesReady: async () => m.ready }));
vi.mock('@/lib/admin/audit-log', () => ({ audit: m.audit }));
vi.mock('@/lib/market-indexer', () => ({ catchUpIndex: m.catchUp, refreshMarkets: m.refresh }));
vi.mock('@/lib/market-index-targets', () => ({ indexTarget: () => m.target }));
vi.mock('@/lib/admin/action-handlers', () => {
  const base = { prepare: m.prepare, run: m.run, target: (p: { id: string }) => `t:${p.id}` };
  return { ACTION_HANDLERS: { publish: { ...base, waits: true }, close: { ...base, waits: false }, forecast: { ...base, waits: false, exchange: true } } };
});

import { memoryActionStore } from './helpers/action-store';
import { memoryAdminStore, softwarePasskey } from './helpers/admin-console';
import { GET, POST } from '@/app/probex-console-internal/actions/[step]/route';
import { POST as cron } from '@/app/api/cron/console-actions/route';
import { ActionRefused } from '@/lib/admin/action-types';
import { createSession } from '@/lib/admin/session';

let admin: ReturnType<typeof memoryAdminStore>;
let queue: ReturnType<typeof memoryActionStore>;
let key: ReturnType<typeof softwarePasskey>;
let cookie: string;

async function register() {
  const { POST: auth } = await import('@/app/probex-console-internal/auth/[step]/route');
  const call = async (step: string, body: unknown) => auth(new NextRequest(`${ORIGIN}/x`, {
    method: 'POST', body: JSON.stringify(body), headers: { origin: ORIGIN, 'content-type': 'application/json' },
  }), { params: Promise.resolve({ step }) });
  const setupCode = 'setup-code-for-tests-0123456789';
  const options = await (await call('register-options', { setupCode })).json();
  const res = await call('register', { setupCode, response: key.register(options.challenge) });
  expect(res.status).toBe(200);
}

async function post(step: string, body: unknown, headers: Record<string, string> = { origin: ORIGIN, cookie }) {
  const res = await POST(new NextRequest(`${ORIGIN}/${SLUG}/actions/${step}`, {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers },
  }), { params: Promise.resolve({ step }) });
  return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text() };
}
const ask = { network: 'testnet', kind: 'publish', input: { id: 'a' } };
async function confirmed(over: Record<string, unknown> = {}) {
  const { body } = await post('prepare', ask);
  return post('confirm', { network: 'testnet', kind: 'publish', payload: body.payload, response: key.assert(body.options.challenge), ...over });
}

beforeEach(async () => {
  for (const [k, v] of Object.entries({
    ADMIN_CONSOLE_PATH: SLUG, ADMIN_RP_ID: 'probex.test', SITE_URL: ORIGIN, DATABASE_URL_ACCOUNTS: 'postgres://accounts.example/db',
    ADMIN_SETUP_CODE: 'setup-code-for-tests-0123456789', NEXT_PUBLIC_ARC_NETWORK: 'testnet', DATABASE_URL: DB, DATABASE_URL_TESTNET: '',
    DATABASE_URL_MAINNET: '', CRON_SECRET: 'read-only-secret-123', CRON_SIGNING_SECRET: 'signing-secret-456',
  })) vi.stubEnv(k, v);
  admin = memoryAdminStore();
  queue = memoryActionStore({ get now() { return Date.now(); } });
  Object.assign(m, { admin: admin.store, actions: queue.store, ready: true });
  m.audit.mockReset().mockResolvedValue(undefined);
  m.run.mockReset().mockResolvedValue({ status: 'done', message: 'Market created' });
  m.prepare.mockReset().mockImplementation(async (_n: string, input: { id?: string }) => ({ payload: { id: input.id, seed: '10' }, summary: [['Market', String(input.id)]] }));
  key = softwarePasskey('probex.test', ORIGIN);
  await register();
  cookie = `__Host-probex-admin=${(await createSession(admin.store, key.id, new Date())).token}`;
});
afterEach(() => vi.unstubAllEnvs());

describe('an action for markets of the exchange', () => {
  const asks = (network: string, kind: string) => post('prepare', { network, kind, input: { id: 'a' } });
  it('runs for mainnet after the same passkey, and only once mainnet has a database of its own', async () => {
    expect(await asks('mainnet', 'forecast')).toMatchObject({ status: 503, body: { error: expect.stringMatching(/DATABASE_URL_MAINNET/) } });
    vi.stubEnv('DATABASE_URL_MAINNET', DB);
    expect((await asks('mainnet', 'forecast')).status).toBe(503);
    vi.stubEnv('DATABASE_URL_MAINNET', 'postgres://mainnet.example/db');
    const { status, body } = await asks('mainnet', 'forecast');
    expect(status).toBe(200); expect(body.waitSeconds).toBe(0); expect(m.run).not.toHaveBeenCalled();
    const done = await post('confirm', { network: 'mainnet', kind: 'forecast', payload: body.payload, response: key.assert(body.options.challenge) });
    expect(done).toMatchObject({ status: 200, body: { report: { status: 'done' } } });
    expect(m.run).toHaveBeenCalledTimes(1);
  });
  it('is refused for testnet, and every other action is refused for mainnet', async () => {
    vi.stubEnv('DATABASE_URL_MAINNET', 'postgres://mainnet.example/db');
    expect((await asks('testnet', 'forecast')).status).toBe(400);
    for (const kind of ['publish', 'close']) expect((await asks('mainnet', kind)).status, kind).toBe(400);
    expect(m.prepare).not.toHaveBeenCalled();
  });
});

describe('who gets an answer', () => {
  it('is a 404 without a session, from another origin, for GET and for an unknown step', async () => {
    for (const step of ['prepare', 'confirm', 'cancel', 'run', 'sync', 'states']) {
      expect((await post(step, ask, { origin: ORIGIN })).status).toBe(404);
      expect((await post(step, ask, { origin: 'https://evil.test', cookie })).status).toBe(404);
    }
    expect(GET().status).toBe(404);
    expect((await post('other', ask)).status).toBe(404);
    expect(m.prepare).not.toHaveBeenCalled();
  });
});

describe('update the site from the chain', () => {
  const report = { complete: false, blocksLeft: 900, error: null };
  beforeEach(() => { m.target = { label: 'V2.1' }; m.catchUp.mockReset().mockResolvedValue(report); m.refresh.mockReset().mockResolvedValue({ known: true, updated: 4 }); });
  it('needs a session only, because it reads the chain and moves nothing, and works before the action tables exist', async () => {
    m.ready = false;
    expect(await post('sync', { network: 'testnet' })).toEqual({ status: 200, body: { sync: report } });
    expect(m.catchUp).toHaveBeenCalledWith(m.target, { budgetMs: expect.any(Number) });
  });
  it('writes the market states first, so results show before the rest is read, and goes on when that fails', async () => {
    const order: string[] = [];
    m.refresh.mockImplementation(async () => { order.push('states'); throw new Error('rpc'); });
    m.catchUp.mockImplementation(async () => { order.push('blocks'); return report; });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await post('sync', { network: 'testnet' })).toEqual({ status: 200, body: { sync: report } });
    log.mockRestore();
    expect(order).toEqual(['states', 'blocks']);
  });
  it('can bring only the market states up to date, in one quick request', async () => {
    expect(await post('states', { network: 'testnet' })).toEqual({ status: 200, body: { updated: 4 } });
    expect(m.refresh).toHaveBeenCalledWith(m.target);
    expect(m.catchUp).not.toHaveBeenCalled();
    expect((await post('states', { network: 'mainnet' })).status).toBe(503);
  });
  it('never writes one network into another network\'s database, and says when there is nothing to read', async () => {
    expect((await post('sync', { network: 'mainnet' })).status).toBe(503);
    expect((await post('sync', { network: 'other' })).status).toBe(400);
    m.target = null;
    expect((await post('sync', { network: 'testnet' })).status).toBe(503);
    expect(m.catchUp).not.toHaveBeenCalled();
  });
});

describe('prepare and confirm', () => {
  it('runs a confirmed action once, as the passkey that confirmed it', async () => {
    const res = await confirmed();
    expect(res).toMatchObject({ status: 200, body: { waitSeconds: 0, report: { status: 'done', message: 'Market created' } } });
    expect(m.run).toHaveBeenCalledTimes(1);
    expect(m.run.mock.calls[0].slice(0, 2)).toEqual(['testnet', { id: 'a', seed: '10' }]);
    expect(m.audit.mock.calls.map((c) => [c[1], c[2]])).toEqual([[key.id, 'action_confirmed'], ['console-actions', 'action_done']]);
  });

  it('refuses another payload, kind or network than the one signed, and a used answer', async () => {
    for (const over of [{ payload: { id: 'b', seed: '10' } }, { payload: { id: 'a', seed: '10', extra: 1 } }, { kind: 'close' }]) {
      const res = await confirmed(over);
      expect(res.status).toBeGreaterThanOrEqual(400);
    }
    const { body } = await post('prepare', ask);
    const send = { network: 'testnet', kind: 'publish', payload: body.payload, response: key.assert(body.options.challenge) };
    expect((await post('confirm', send)).status).toBe(200);
    expect((await post('confirm', send)).status).toBeGreaterThanOrEqual(400);
    expect(m.run).toHaveBeenCalledTimes(1);
  });

  it('a session alone is not enough: no answer, a sign-in answer or an unverified user runs nothing', async () => {
    expect((await confirmed({ response: undefined })).status).toBeGreaterThanOrEqual(400);
    expect((await confirmed({ response: key.assert('a-challenge-nobody-issued') })).status).toBeGreaterThanOrEqual(400);
    const { body } = await post('prepare', ask);
    expect((await post('confirm', { ...ask, payload: body.payload, response: key.assert(body.options.challenge, { userVerified: false }) })).status).toBeGreaterThanOrEqual(400);
    expect(m.run).not.toHaveBeenCalled();
    expect(queue.rows.size).toBe(0);
  });

  it('passes a refusal on with its details, and hides an unexpected error', async () => {
    m.prepare.mockRejectedValueOnce(new ActionRefused('Settlement warnings', 409, { needsAcknowledgement: true }));
    expect(await post('prepare', ask)).toEqual({ status: 409, body: { error: 'Settlement warnings', needsAcknowledgement: true } });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    m.prepare.mockRejectedValueOnce(new Error('connect to secret-host failed'));
    const res = await post('prepare', ask);
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toContain('secret-host');
    log.mockRestore();
  });

  it('refuses an unknown action or network, the other network, and a network without the tables', async () => {
    expect((await post('prepare', { ...ask, kind: 'constructor' })).status).toBe(400);
    expect((await post('prepare', { ...ask, network: 'devnet' })).status).toBe(400);
    expect((await post('prepare', { ...ask, network: 'mainnet' })).status).toBe(400);
    m.ready = false;
    expect(await post('prepare', ask)).toMatchObject({ status: 503, body: { error: expect.stringMatching(/018 and 019/) } });
  });
});

describe('cancel', () => {
  it('needs only a session, and says when it is too late', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    await queue.store.insert({ id, kind: 'publish', payload: {}, payloadHash: '', target: 't:a', actor: 'pk', waitSeconds: 600 });
    expect((await post('cancel', { network: 'testnet', id })).body).toEqual({ cancelled: true });
    expect((await post('cancel', { network: 'testnet', id })).status).toBe(409);
    expect((await post('cancel', { network: 'testnet', id: "x' or 1=1" })).status).toBe(400);
  });
});

describe('run now', () => {
  const id = '22222222-2222-4222-8222-222222222222';
  const add = (waitSeconds: number) => queue.store.insert({ id, kind: 'publish', payload: { id: 'a', seed: '10' }, payloadHash: '', target: 't:a', actor: 'pk', waitSeconds });
  const run = (over: object = {}) => post('run', { network: 'testnet', id, ...over });

  it('runs a confirmed action once its wait is over, once, and records who started it', async () => {
    await add(0);
    expect(await run({ payload: { id: 'b' }, kind: 'close' })).toMatchObject({ status: 200, body: { report: { status: 'done', message: 'Market created' } } });
    expect(m.run.mock.calls[0].slice(0, 2)).toEqual(['testnet', { id: 'a', seed: '10' }]);
    expect(m.audit.mock.calls.map((c) => [c[1], c[2]])).toEqual([[key.id, 'action_run_now'], ['console-actions', 'action_done']]);
    expect((await run()).status).toBe(409);
    expect(m.run).toHaveBeenCalledTimes(1);
  });

  it('never shortens the wait, and runs nothing cancelled, unknown, on the other network or unaudited', async () => {
    await add(600);
    expect(await run()).toMatchObject({ status: 409, body: { error: expect.stringMatching(/wait is not over/) } });
    expect(queue.rows.get(id)!.status).toBe('scheduled');
    await queue.store.cancel(id);
    expect((await run()).status).toBe(409);
    expect((await run({ id: '33333333-3333-4333-8333-333333333333' })).status).toBe(409);
    expect((await run({ id: 'x' })).status).toBe(400);
    queue.rows.clear();
    await add(0);
    expect((await run({ network: 'mainnet' })).status).toBe(503);
    m.audit.mockRejectedValueOnce(new Error('audit down'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await run()).status).toBe(503);
    log.mockRestore();
    expect(m.run).not.toHaveBeenCalled();
    expect(queue.rows.get(id)!.status).toBe('scheduled');
  });
});

describe('the console-actions job', () => {
  const call = (network = 'testnet', secret = 'signing-secret-456') => cron(new Request(`http://localhost/api/cron/console-actions?network=${network}`, {
    method: 'POST', headers: { authorization: `Bearer ${secret}` },
  }));
  const add = (waitSeconds: number, id: string) => queue.store.insert({ id, kind: 'publish', payload: { id }, payloadHash: '', target: null, actor: 'pk', waitSeconds });

  it('runs what is due and leaves what still waits', async () => {
    await add(0, 'due');
    await add(600, 'waiting');
    expect(await (await call()).json()).toMatchObject({ stale: 0, ran: [{ id: 'due', status: 'done' }] });
    expect(queue.rows.get('waiting')!.status).toBe('scheduled');
  });

  it('does nothing for the network this site does not run, or before the migrations', async () => {
    await add(0, 'due');
    expect((await call('mainnet')).ok).toBe(false);
    m.ready = false;
    expect(await (await call()).json()).toMatchObject({ skipped: true, reason: expect.stringMatching(/migrations/) });
    m.ready = true;
    vi.stubEnv('DATABASE_URL_TESTNET', 'postgres://other.example/db');
    expect(await (await call()).json()).toMatchObject({ skipped: true, reason: expect.stringMatching(/not the one the market jobs use/) });
    expect(m.run).not.toHaveBeenCalled();
  });
});

describe('every console endpoint', () => {
  const routeFiles = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? routeFiles(path) : name === 'route.ts' ? [path.replaceAll('\\', '/')] : [];
  });
  it('is one of the three known routes, and only the action route can act, after a fresh passkey', () => {
    expect(routeFiles('src/app/probex-console-internal').sort()).toEqual([
      'src/app/probex-console-internal/actions/[step]/route.ts', 'src/app/probex-console-internal/auth/[step]/route.ts',
      'src/app/probex-console-internal/exchange/[step]/route.ts',
    ]);
    // Mainnet: it hands on what the owner's wallet signed, after the session check. It has no key, no database and no action.
    const relay = readFileSync('src/app/probex-console-internal/exchange/[step]/route.ts', 'utf8');
    expect(relay.indexOf('readSession(')).toBeGreaterThan(0);
    expect(relay.indexOf('if (!session')).toBeLessThan(relay.indexOf('request.text()'));
    expect(relay).not.toMatch(/scheduleAction|runAction|getSql|signer|PRIVATE_KEY|walletClient/);
    const source = readFileSync('src/app/probex-console-internal/actions/[step]/route.ts', 'utf8');
    expect(source.indexOf('readSession(')).toBeLessThan(source.indexOf('request.json()'));
    expect(source.indexOf('await requireFreshPasskey(')).toBeLessThan(source.indexOf('await scheduleAction('));
  });
  it('the old operator pages, routes and shared secret are gone', () => {
    const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : [path.replaceAll('\\', '/')];
    });
    const sources = files('src').filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__'));
    expect(sources.filter((f) => /\/app\/(api\/)?ops\//.test(f))).toEqual([]);
    expect(sources.filter((f) => /OPS_ADMIN_SECRET|\/api\/ops\/|ops-auth/.test(readFileSync(f, 'utf8')))).toEqual([]);
    for (const env of ['.env.example', '.env.mainnet.example']) expect(readFileSync(env, 'utf8')).not.toContain('OPS_ADMIN_SECRET');
  });
});
