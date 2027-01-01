import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mainnet plan PR 8: the owner console's read-only views. Every view needs a session, every query stays on one
// network's chain and canonical events, pages hold at most 100 rows, and a look at a user is audited first.
const SLUG = 'owner-console-0123456789';
const ORIGIN = 'https://probex.test';
const USER = '0x1111111111111111111111111111111111111111';

const notFoundError = new Error('NEXT_NOT_FOUND');
const cookieJar = vi.hoisted(() => ({ value: undefined as string | undefined }));
const memory = vi.hoisted(() => ({ store: null as unknown }));
const db = vi.hoisted(() => ({
  calls: [] as { network: string | undefined; text: string; values: unknown[] }[],
  failAudit: false,
  answer: null as null | ((text: string) => Promise<unknown[]>),
}));

vi.mock('next/navigation', () => ({ notFound: () => { throw notFoundError; }, redirect: (to: string) => { throw { redirect: to }; }, useRouter: () => ({ refresh() {} }) }));
vi.mock('@/lib/trend-drafts', async (original) => ({ ...(await original<object>()), livePriceMap: async () => ({}) }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => (cookieJar.value ? { value: cookieJar.value } : undefined) }),
}));
vi.mock('@/lib/admin/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/admin/store')>();
  return { ...actual, sqlAdminStore: () => memory.store };
});
vi.mock('@/lib/db', () => ({
  getSql: (network?: string) => (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');
    db.calls.push({ network, text, values });
    if (db.failAudit && text.includes('insert into admin_audit')) return Promise.reject(new Error('relation "admin_audit" does not exist'));
    return db.answer ? db.answer(text) : Promise.resolve([]);
  },
}));

import { memoryAdminStore } from './helpers/admin-console';
import { streamedHtml } from './helpers/server-tree';
import { returnPath } from '@/lib/admin/return-path';
import { createSession } from '@/lib/admin/session';
import {
  addressParam, addressSearch, consoleNetwork, getUserDetail, listMarkets, listTrades, listUsers, marketStateParam,
  networkDatabaseReady, pageParam, PAGE_SIZE, usdcParam,
} from '@/lib/admin/views';
import { getNetwork } from '@/lib/networks';

const CONSOLE_DIR = 'src/app/probex-console-internal';
const VIEW_PAGES = ['support/page', 'page', 'users/page', 'users/[address]/page', 'markets/page', 'trades/page', 'costs/page',
  'creation/page', 'settlement/page', 'controls/page', 'report/page', 'audit/page'] as const;

type PageModule = { default: (props: unknown) => Promise<unknown> };
const props = (search: Record<string, string> = {}, address = USER) => ({
  params: Promise.resolve({ address }),
  searchParams: Promise.resolve(search),
});
const LOADERS: Record<(typeof VIEW_PAGES)[number], () => Promise<unknown>> = {
  page: () => import('@/app/probex-console-internal/page'),
  'users/page': () => import('@/app/probex-console-internal/users/page'),
  'users/[address]/page': () => import('@/app/probex-console-internal/users/[address]/page'),
  'markets/page': () => import('@/app/probex-console-internal/markets/page'),
  'trades/page': () => import('@/app/probex-console-internal/trades/page'),
  'costs/page': () => import('@/app/probex-console-internal/costs/page'),
  'creation/page': () => import('@/app/probex-console-internal/creation/page'),
  'settlement/page': () => import('@/app/probex-console-internal/settlement/page'),
  'controls/page': () => import('@/app/probex-console-internal/controls/page'),
  'report/page': () => import('@/app/probex-console-internal/report/page'),
  'audit/page': () => import('@/app/probex-console-internal/audit/page'),
  'support/page': () => import('@/app/probex-console-internal/support/page'),
};
const load = (page: (typeof VIEW_PAGES)[number]) => LOADERS[page]() as Promise<PageModule>;

let mem: ReturnType<typeof memoryAdminStore>;
async function signIn() {
  const { token } = await createSession(mem.store, 'pk1', new Date());
  cookieJar.value = token;
}

beforeEach(() => {
  mem = memoryAdminStore();
  memory.store = mem.store;
  cookieJar.value = undefined;
  db.calls = [];
  db.failAudit = false;
  db.answer = null;
  vi.stubEnv('ADMIN_CONSOLE_PATH', SLUG);
  vi.stubEnv('ADMIN_RP_ID', 'probex.test');
  vi.stubEnv('SITE_URL', ORIGIN);
  vi.stubEnv('DATABASE_URL_ACCOUNTS', 'postgres://accounts.example/db');
  vi.stubEnv('DATABASE_URL_TESTNET', 'postgres://testnet.example/db');
  vi.stubEnv('DATABASE_URL_MAINNET', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

function pageFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return pageFiles(path);
    return name === 'page.tsx' ? [path.replaceAll('\\', '/')] : [];
  });
}

describe('console views need a session', () => {
  it('lists every console page here, so a new page cannot skip the session check unnoticed', () => {
    const pages = pageFiles(CONSOLE_DIR).map((p) => p.slice(CONSOLE_DIR.length + 1, -'.tsx'.length)).sort();
    expect(pages).toEqual([...VIEW_PAGES, 'login/page', 'setup/page'].sort());
    for (const page of VIEW_PAGES) {
      expect(readFileSync(`${CONSOLE_DIR}/${page}.tsx`, 'utf8')).toMatch(/await requireAdminSession\(/);
    }
  });

  const PATH: Record<string, string> = { page: '', 'users/[address]/page': `/users/${USER}` };
  it.each(VIEW_PAGES)('%s asks for a sign-in without a session, reads nothing, and is where the owner comes back to', async (page) => {
    const mod = await load(page);
    const wanted = `${PATH[page] ?? `/${page.replace(/\/page$/, '')}`}?net=testnet`;
    await expect(mod.default(props({ net: 'testnet' }))).rejects.toEqual({ redirect: `/${SLUG}/login?${new URLSearchParams({ next: wanted })}` });
    expect(db.calls).toEqual([]);
    expect(returnPath(wanted)).toBe(wanted);
  });

  it.each(VIEW_PAGES)('%s is a 404 while the console is off', async (page) => {
    vi.stubEnv('ADMIN_CONSOLE_PATH', '');
    await expect((await load(page)).default(props({ net: 'testnet' }))).rejects.toBe(notFoundError);
  });

  it.each(VIEW_PAGES)('%s renders with a live session', async (page) => {
    await signIn();
    const mod = await load(page);
    await expect(mod.default(props({ net: 'testnet' }))).resolves.toBeTruthy();
  });
});

describe('where a sign-in leads back to', () => {
  it('keeps the filters of the page', () => {
    expect(returnPath('/trades?net=testnet&side=YES&min=2.5')).toBe('/trades?net=testnet&side=YES&min=2.5');
    expect(returnPath(`/users/${USER}?net=testnet`)).toBe(`/users/${USER}?net=testnet`);
  });
  it('is the console home for anything that is not a console page', () => {
    for (const bad of [
      undefined, ['/audit'], 'https://evil.test', '//evil.test', '/\\evil.test', '.evil.test', '@evil.test', ':80/', '/settlement/../../markets', '/settlement/', '/settlement#x', '/settlement\n', '/login', '/setup',
      '/auth/logout-all', '/actions/run', '/users/0x12', '/%2f/evil.test', 'javascript:alert(1)', `/audit?${'a'.repeat(600)}`,
    ]) expect(returnPath(bad)).toBe('');
  });
  it('cannot leave the console through the query either', () => {
    const back = new URL(`${ORIGIN}/${SLUG}${returnPath('/audit?x=//evil.test#//evil.test&next=https://evil.test')}`);
    expect([back.origin, back.pathname, back.hash]).toEqual([ORIGIN, `/${SLUG}/audit`, '']);
  });
});

describe('a slow or broken read', () => {
  /** The user page is left out: its audit row must be written before anything shows. */
  const STREAMED = VIEW_PAGES.filter((p) => p !== 'users/[address]/page');
  const testnet = () => { vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet'); vi.stubEnv('DATABASE_URL', 'postgres://testnet.example/db'); };
  const html = async (page: (typeof VIEW_PAGES)[number]) => streamedHtml(await (await load(page)).default(props({ net: 'testnet' })) as never);

  it.each(STREAMED)('%s shows its frame at once, whatever the database takes', async (page) => {
    await signIn();
    testnet();
    db.answer = () => new Promise(() => {});
    await expect((await load(page)).default(props({ net: 'testnet' }))).resolves.toBeTruthy();
  });

  it.each(STREAMED)('%s says calmly what could not be read, without the reason', async (page) => {
    await signIn();
    testnet();
    db.answer = () => Promise.reject(new Error('relation "secret_table" does not exist'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await html(page);
    log.mockRestore();
    expect(out).toMatch(/could not be read|unavailable right now|is not applied, so nothing is recorded/);
    expect(out).not.toContain('secret_table');
    expect(out).toContain('aria-label="Console views"');
  });

  it('the creation page does not ask for a promotion table that is not there, logs nothing and offers no button for it', async () => {
    await signIn();
    testnet();
    db.answer = async (text) => (text.includes('to_regclass') ? [{ ok: text.includes('admin_actions') }] : []);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await html('creation/page');
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
    expect(out).toContain('Venue promotions are not set up on this network');
    expect(out).not.toContain('Refresh from venues');
    expect(db.calls.some((c) => /from promotion_candidates/.test(c.text))).toBe(false);
  });

  it('the creation page offers the paid Grok call only when its key is set', async () => {
    await signIn();
    testnet();
    vi.stubEnv('XAI_API_KEY', '');
    expect(await html('creation/page')).toMatch(/<button[^>]*disabled=""[^>]*>Ask Grok for ideas \(paid\)<\/button>/);
    vi.stubEnv('XAI_API_KEY', 'test-value');
    expect(await html('creation/page')).not.toMatch(/disabled=""[^>]*>Ask Grok for ideas/);
  });

  it('trading can always be paused, also while the pause state cannot be read', async () => {
    await signIn();
    testnet();
    db.answer = () => Promise.reject(new Error('down'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await html('controls/page')).toMatch(/Pause all trading<\/button>/);
    log.mockRestore();
  });
});

it('every console table scrolls in its own box, so a phone never scrolls the page sideways', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.tsx') ? [path] : [];
  });
  for (const file of files(CONSOLE_DIR)) {
    const source = readFileSync(file, 'utf8');
    expect([file, (source.match(/<div className="overflow-x-auto">\s*<table/g) ?? []).length]).toEqual([file, (source.match(/<table/g) ?? []).length]);
  }
});

describe('user detail', () => {
  it('writes an audit row to that network before reading the wallet', async () => {
    await signIn();
    const mod = await load('users/[address]/page');
    await mod.default(props({ net: 'testnet' }, USER.toUpperCase().replace('0X', '0x')));
    expect(db.calls[0].text).toContain('insert into admin_audit');
    expect(db.calls[0].network).toBe('testnet');
    expect(db.calls[0].values.slice(0, 2)).toEqual(['pk1', 'view_user']);
    expect(db.calls[0].values[3]).toBe(JSON.stringify({ address: USER }));
    expect(db.calls.length).toBeGreaterThan(1);
  });

  it('shows nothing when the audit row cannot be written', async () => {
    await signIn();
    db.failAudit = true;
    const mod = await load('users/[address]/page');
    await expect(mod.default(props({ net: 'testnet' }))).rejects.toThrow(/admin_audit/);
    expect(db.calls.map((c) => c.text).filter((t) => !t.includes('insert into admin_audit'))).toEqual([]);
  });

  it('is a 404 for something that is not an address', async () => {
    const mod = await load('users/[address]/page');
    await expect(mod.default(props({ net: 'testnet' }, '0x1234'))).rejects.toBe(notFoundError);
    await signIn();
    await expect(mod.default(props({ net: 'testnet' }, '0x1234'))).rejects.toBe(notFoundError);
    expect(db.calls).toEqual([]);
  });
});

describe('a network without a database', () => {
  it('shows a notice instead of querying, and writes no audit row', async () => {
    await signIn();
    expect(networkDatabaseReady('mainnet')).toBe(false);
    for (const page of VIEW_PAGES) {
      const mod = await load(page);
      await expect(mod.default(props({ net: 'mainnet' }))).resolves.toBeTruthy();
    }
    expect(db.calls).toEqual([]);
  });
});

describe('queries', () => {
  const chain = BigInt(getNetwork('testnet').chainId);

  it('stay on the network chain and count only canonical events', async () => {
    await listUsers('testnet', null, 1);
    await listTrades('testnet', {});
    await listMarkets('testnet', {});
    await getUserDetail('testnet', USER);
    for (const call of db.calls) {
      expect(call.network).toBe('testnet');
      expect(call.values).toContain(chain);
      if (call.text.includes('indexed_events_v2')) expect(call.text).toMatch(/canonical/);
    }
  });

  it('return at most 100 rows a page and clamp the page number', async () => {
    expect(PAGE_SIZE).toBe(100);
    await listTrades('testnet', { page: 3 });
    expect(db.calls[0].text).toMatch(/limit \? offset \?$/);
    expect(db.calls[0].values.slice(-2)).toEqual([100, 200]);
    expect(pageParam({ page: '0' })).toBe(1);
    expect(pageParam({ page: '99999' })).toBe(1000);
    expect(pageParam({ page: 'x' })).toBe(1);
  });

  it('pass every filter as a parameter', async () => {
    await listTrades('testnet', { market: USER, trader: USER, side: 'NO', minUsdcRaw: 2_500_000n, days: 7 });
    const values = db.calls[0].values;
    expect(values).toEqual(expect.arrayContaining([USER, false, '2500000', 7]));
    expect(db.calls[0].text).not.toContain(USER);
  });
});

describe('input parsing', () => {
  it('takes only hex for address search, so no LIKE wildcard gets through', () => {
    expect(addressSearch('0xAB12')).toBe('0xab12');
    expect(addressSearch('ab12')).toBe('0xab12');
    expect(addressSearch('%')).toBeNull();
    expect(addressSearch('0x_1')).toBeNull();
    expect(addressSearch(`0x${'a'.repeat(41)}`)).toBeNull();
  });

  it('accepts only full addresses where one is needed', () => {
    expect(addressParam(USER.toUpperCase().replace('0X', '0x'))).toBe(USER);
    expect(addressParam('0x1234')).toBeNull();
    expect(addressParam(undefined)).toBeNull();
  });

  it('reads USDC amounts exactly', () => {
    expect(usdcParam('12.5')).toBe(12_500_000n);
    expect(usdcParam('0.000001')).toBe(1n);
    expect(usdcParam('3')).toBe(3_000_000n);
    expect(usdcParam('1.0000001')).toBeNull();
    expect(usdcParam('-1')).toBeNull();
  });

  it('picks the network and market state only from known values', () => {
    expect(consoleNetwork({ net: 'mainnet' }, 'testnet')).toBe('mainnet');
    expect(consoleNetwork({ net: 'devnet' }, 'testnet')).toBe('testnet');
    expect(marketStateParam('open')).toBe('OPEN');
    expect(marketStateParam('DROP TABLE')).toBeNull();
  });
});
