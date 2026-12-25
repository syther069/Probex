import { readFileSync } from 'node:fs';
import { isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// RF5 (mainnet plan): the console is hidden behind its private path, asks for a sign-in there, is never indexed, and takes same-origin POST only.
const SLUG = 'owner-console-0123456789';
const ORIGIN = 'https://probex.test';

const notFoundError = new Error('NEXT_NOT_FOUND');
const cookieJar = vi.hoisted(() => ({ value: undefined as string | undefined }));
const memory = vi.hoisted(() => ({ store: null as unknown }));

vi.mock('next/navigation', () => ({ notFound: () => { throw notFoundError; }, redirect: (to: string) => { throw { redirect: to }; }, useRouter: () => ({}) }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => (cookieJar.value ? { value: cookieJar.value } : undefined) }),
}));
vi.mock('@/lib/admin/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/admin/store')>();
  return { ...actual, sqlAdminStore: () => memory.store };
});

import { memoryAdminStore } from './helpers/admin-console';
import { consoleConfig, consoleRoute, CONSOLE_INTERNAL_PREFIX } from '@/lib/admin/config';
import { createSession, SESSION_IDLE_MS } from '@/lib/admin/session';

function stubConsoleEnv() {
  vi.stubEnv('ADMIN_CONSOLE_PATH', SLUG);
  vi.stubEnv('ADMIN_RP_ID', 'probex.test');
  vi.stubEnv('SITE_URL', ORIGIN);
  vi.stubEnv('DATABASE_URL_ACCOUNTS', 'postgres://accounts.example/db');
}

let mem: ReturnType<typeof memoryAdminStore>;
beforeEach(() => {
  mem = memoryAdminStore();
  memory.store = mem.store;
  cookieJar.value = undefined;
  stubConsoleEnv();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('consoleConfig', () => {
  const env = { ADMIN_CONSOLE_PATH: SLUG, ADMIN_RP_ID: 'probex.test', SITE_URL: ORIGIN, DATABASE_URL_ACCOUNTS: 'postgres://a/b' };

  it('is on with every setting and takes the origin from SITE_URL', () => {
    expect(consoleConfig(env)).toEqual({ slug: SLUG, rpID: 'probex.test', rpName: 'Probex console', origin: ORIGIN });
  });

  it('accepts a parent domain as the relying party id', () => {
    expect(consoleConfig({ ...env, SITE_URL: 'https://www.probex.test' })?.origin).toBe('https://www.probex.test');
  });

  it.each([
    ['no path', { ADMIN_CONSOLE_PATH: '' }],
    ['a short path', { ADMIN_CONSOLE_PATH: 'admin' }],
    ['a path with a slash', { ADMIN_CONSOLE_PATH: 'owner/console-0123456789' }],
    ['no relying party id', { ADMIN_RP_ID: '' }],
    ['a relying party id for another site', { ADMIN_RP_ID: 'evil.test' }],
    ['a look-alike domain', { SITE_URL: 'https://notprobex.test' }],
    ['no accounts database', { DATABASE_URL_ACCOUNTS: '' }],
  ])('is off with %s', (_name, override) => {
    expect(consoleConfig({ ...env, ...override })).toBeNull();
  });
});

describe('consoleRoute', () => {
  it('rewrites the console path and its sub-paths', () => {
    expect(consoleRoute(`/${SLUG}`, SLUG)).toEqual({ kind: 'rewrite', path: CONSOLE_INTERNAL_PREFIX });
    expect(consoleRoute(`/${SLUG}/auth/login`, SLUG)).toEqual({ kind: 'rewrite', path: `${CONSOLE_INTERNAL_PREFIX}/auth/login` });
  });

  it('does not match a longer path that starts with the same text', () => {
    expect(consoleRoute(`/${SLUG}x`, SLUG)).toBeNull();
  });

  it('hides the internal folder, also when the console is off', () => {
    expect(consoleRoute(CONSOLE_INTERNAL_PREFIX, SLUG)).toEqual({ kind: 'hide' });
    expect(consoleRoute(`${CONSOLE_INTERNAL_PREFIX}/login`, null)).toEqual({ kind: 'hide' });
  });

  it('leaves other paths alone', () => {
    expect(consoleRoute('/markets', SLUG)).toBeNull();
    expect(consoleRoute(`/${SLUG}`, null)).toBeNull();
  });
});

describe('proxy', () => {
  async function run(url: string) {
    const { proxy } = await import('@/proxy');
    return proxy(new NextRequest(url));
  }

  it('serves the console with noindex and no-store, even during maintenance', async () => {
    vi.stubEnv('MAINTENANCE_MODE', 'true');
    const res = await run(`${ORIGIN}/${SLUG}/login?x=1`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-middleware-rewrite')).toBe(`${ORIGIN}${CONSOLE_INTERNAL_PREFIX}/login?x=1`);
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends direct requests for the internal folder to the normal 404', async () => {
    vi.stubEnv('MAINTENANCE_MODE', 'false');
    const res = await run(`${ORIGIN}${CONSOLE_INTERNAL_PREFIX}`);
    expect(res.headers.get('x-middleware-rewrite')).toBe(`${ORIGIN}/probex-hidden-route`);
  });

  it('gives the internal folder the maintenance page like any other path during maintenance', async () => {
    vi.stubEnv('MAINTENANCE_MODE', 'true');
    expect((await run(`${ORIGIN}${CONSOLE_INTERNAL_PREFIX}/login`)).status).toBe(503);
  });

  it('does nothing for the console path while the console is off', async () => {
    vi.stubEnv('MAINTENANCE_MODE', 'false');
    vi.stubEnv('ADMIN_CONSOLE_PATH', '');
    expect((await run(`${ORIGIN}/${SLUG}`)).headers.get('x-middleware-rewrite')).toBeNull();
  });
});

describe('console pages (RF5)', () => {
  async function home() {
    const page = await import('@/app/probex-console-internal/page');
    return page.default({ searchParams: Promise.resolve({}) });
  }

  it('sends a visit without a session to the sign-in page of the same private path', async () => {
    await expect(home()).rejects.toEqual({ redirect: `/${SLUG}/login` });
  });

  it('says that the session ended when the browser still has its cookie, and never extends it', async () => {
    const { token } = await createSession(mem.store, 'pk1', new Date(Date.now() - SESSION_IDLE_MS - 1_000));
    cookieJar.value = token;
    await expect(home()).rejects.toEqual({ redirect: `/${SLUG}/login?expired=1` });
    await expect(home()).rejects.toEqual({ redirect: `/${SLUG}/login?expired=1` });
    cookieJar.value = 'made-up-token';
    await expect(home()).rejects.toEqual({ redirect: `/${SLUG}/login?expired=1` });
  });

  it('is a 404 when the console is off, even with a valid session', async () => {
    const { token } = await createSession(mem.store, 'pk1', new Date());
    cookieJar.value = token;
    vi.stubEnv('ADMIN_RP_ID', '');
    await expect(home()).rejects.toBe(notFoundError);
  });

  it('renders with a live session', async () => {
    const { token } = await createSession(mem.store, 'pk1', new Date());
    cookieJar.value = token;
    await expect(home()).resolves.toBeTruthy();
  });

  async function login(search: Record<string, string | string[]>) {
    const page = await import('@/app/probex-console-internal/login/page');
    const element = await page.default({ searchParams: Promise.resolve(search) }) as ReactElement<{ children: unknown[] }>;
    const form = element.props.children.find((c): c is ReactElement<{ to: string }> => isValidElement(c) && typeof c.type === 'function');
    return { html: renderToStaticMarkup(element), to: form?.props.to };
  }
  it('the sign-in page says why the owner is there, only after a session ended', async () => {
    expect((await login({ expired: '1' })).html).toContain('You were signed out after 30 minutes');
    expect((await login({})).html).not.toContain('signed out');
  });
  it('the sign-in leads back to the wanted console page, and never to an outside address', async () => {
    expect((await login({ next: '/settlement?net=testnet' })).to).toBe(`/${SLUG}/settlement?net=testnet`);
    for (const next of ['https://evil.test', '//evil.test', '/../markets', ['/audit', '/users']]) expect((await login({ next })).to).toBe(`/${SLUG}`);
    expect((await login({})).to).toBe(`/${SLUG}`);
  });
  it('the sign-in page is a 404 while the console is off', async () => {
    vi.stubEnv('ADMIN_CONSOLE_PATH', '');
    await expect(login({})).rejects.toBe(notFoundError);
  });

  it('keeps setup a 404 once registration is closed', async () => {
    vi.stubEnv('ADMIN_SETUP_CODE', '');
    const setup = await import('@/app/probex-console-internal/setup/page');
    await expect(setup.default()).rejects.toBe(notFoundError);
  });

  it('marks every console page noindex', async () => {
    const { metadata } = await import('@/app/probex-console-internal/layout');
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
  });

  it('keeps the secret path out of robots.txt and the sitemap source', async () => {
    const robots = (await import('@/app/robots')).default();
    expect(JSON.stringify(robots)).not.toContain(SLUG);
    expect(readFileSync('src/app/sitemap.ts', 'utf8')).not.toMatch(/console/i);
  });
});

describe('console endpoints', () => {
  async function post(step: string, body: unknown, headers: Record<string, string> = { origin: ORIGIN }) {
    const { POST } = await import('@/app/probex-console-internal/auth/[step]/route');
    const request = new NextRequest(`${ORIGIN}${CONSOLE_INTERNAL_PREFIX}/auth/${step}`, {
      method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers },
    });
    return POST(request, { params: Promise.resolve({ step }) });
  }

  it('is a 404 from another origin', async () => {
    await mem.store.insertPasskeyCapped({ id: 'pk1', publicKey: new Uint8Array(77), counter: 0, transports: [], label: 'x' }, 2, new Date());
    expect((await post('login-options', {})).status).toBe(200);
    expect((await post('login-options', {}, { origin: 'https://evil.test' })).status).toBe(404);
    expect((await post('login-options', {}, {})).status).toBe(404);
  });

  it('is a 404 while the console is off', async () => {
    vi.stubEnv('DATABASE_URL_ACCOUNTS', '');
    expect((await post('login-options', {})).status).toBe(404);
  });

  it('is a 404 for sign-in before any passkey exists, and for unknown steps', async () => {
    expect((await post('login-options', {})).status).toBe(404);
    expect((await post('nope', {})).status).toBe(404);
  });

  it('is a 404 for registration without a setup code configured', async () => {
    vi.stubEnv('ADMIN_SETUP_CODE', '');
    expect((await post('register-options', { setupCode: 'x' })).status).toBe(404);
  });

  it('returns options and stores the challenge when registration is open', async () => {
    vi.stubEnv('ADMIN_SETUP_CODE', 'setup-code-for-tests-0123456789');
    const res = await post('register-options', { setupCode: 'setup-code-for-tests-0123456789' });
    expect(res.status).toBe(200);
    const options = await res.json();
    expect(options.rp).toEqual({ name: 'Probex console', id: 'probex.test' });
    expect(options.authenticatorSelection.userVerification).toBe('required');
    expect(mem.challenges.has(options.challenge)).toBe(true);
  });

  it('refuses a malformed sign-in without crashing', async () => {
    await mem.store.insertPasskeyCapped({ id: 'pk1', publicKey: new Uint8Array(77), counter: 0, transports: [], label: 'x' }, 2, new Date());
    const res = await post('login', { response: 'junk' });
    expect(res.status).toBe(400);
    expect(mem.events.map((e) => e.kind)).toEqual(['login_failed']);
  });

  it('signs out only with a live session, and clears the cookie', async () => {
    expect((await post('logout', {})).status).toBe(404);
    const { token } = await createSession(mem.store, 'pk1', new Date());
    const res = await post('logout-all', {}, { origin: ORIGIN, cookie: `__Host-probex-admin=${token}` });
    expect(res.status).toBe(200);
    expect(mem.sessions.size).toBe(0);
    expect(res.headers.get('set-cookie')).toMatch(/__Host-probex-admin=;.*Max-Age=0/i);
  });

  it('sets a __Host- cookie that is httpOnly, Secure and SameSite=Strict', async () => {
    const { sessionCookie } = await import('@/lib/admin/session');
    expect(sessionCookie('t')).toMatchObject({ name: '__Host-probex-admin', httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
  });
});

describe('migrations', () => {
  const accounts = readFileSync('db/migrations/accounts/001_admin_console.sql', 'utf8');
  const audit = readFileSync('db/migrations/018_admin_audit.sql', 'utf8');

  it('creates the sign-in tables in the accounts database', () => {
    for (const table of ['admin_passkeys', 'admin_challenges', 'admin_sessions', 'admin_auth_events']) {
      expect(accounts).toContain(`create table if not exists ${table}`);
    }
    expect(accounts).not.toMatch(/private|secret/i);
  });

  it('makes the per-network audit log append-only', () => {
    expect(audit).toContain('create table if not exists admin_audit');
    expect(audit).toMatch(/before update or delete on admin_audit/);
  });
});

describe('audit', () => {
  it('writes the action with a payload hash to that network database', async () => {
    const calls: { text: string; values: unknown[] }[] = [];
    const fake = (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ text: strings.join('?'), values });
      return Promise.resolve([]);
    };
    vi.doMock('@/lib/db', () => ({ getSql: vi.fn(() => fake) }));
    vi.resetModules();
    const { audit } = await import('@/lib/admin/audit-log');
    const db = await import('@/lib/db');
    await audit('mainnet', 'pk1', 'publish', { b: 2, a: 1 }, null);
    expect(db.getSql).toHaveBeenCalledWith('mainnet');
    expect(calls[0].text).toContain('insert into admin_audit');
    expect(calls[0].values[0]).toBe('pk1');
    expect(calls[0].values[2]).toMatch(/^[0-9a-f]{64}$/);
    expect(calls[0].values[3]).toBe('{"a":1,"b":2}');
    vi.doUnmock('@/lib/db');
  });
});
