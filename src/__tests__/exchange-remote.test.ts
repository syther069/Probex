import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The way to an exchange server on another computer: only once mainnet is open in the code, only https, only with the secret. */
const h = vi.hoisted(() => ({ mainnet: { status: 'live', local: false, exchange: '0xe5' as string | null } }));
vi.mock('@/lib/networks', async (original) => {
  const real = await original<typeof import('@/lib/networks')>();
  return { ...real, getNetwork: (id: 'testnet' | 'mainnet') => (id === 'mainnet' ? { ...real.getNetwork(id), ...h.mainnet } : real.getNetwork(id)) };
});
import { askExchange, exchangeForConsole, exchangeUrl, ExchangeUnavailable } from '@/lib/exchange/server';

const URL_THERE = 'https://exchange.example'; const SECRET = 'k'.repeat(20) + '-Test_0123456789';
const fetched = vi.fn(); let log: ReturnType<typeof vi.spyOn>;
const set = (url: string | undefined, secret: string | undefined) => { vi.stubEnv('EXCHANGE_URL', url); vi.stubEnv('EXCHANGE_SITE_SECRET', secret); };
beforeEach(() => {
  h.mainnet = { status: 'live', local: false, exchange: '0xe5' }; set(URL_THERE, SECRET); vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('EXCHANGE_LOCAL_URL', '');
  vi.stubGlobal('fetch', fetched); fetched.mockReset().mockImplementation(async () => Response.json({ ok: true })); log = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); log.mockRestore(); });

describe('the exchange server on another computer', () => {
  it('is asked over https with the secret in the header, and never follows a redirect with it', async () => {
    expect(exchangeUrl()).toBe(URL_THERE);
    await askExchange('rules'); await askExchange('orders', '{}');
    for (const [url, init] of fetched.mock.calls) { expect(url).toMatch(/^https:\/\/exchange\.example\/v1\/(rules|orders)$/); expect(init.headers.authorization).toBe(`Bearer ${SECRET}`); expect(init.redirect).toBe('error'); }
    expect(fetched.mock.calls[1][1].headers['content-type']).toBe('application/json');
  });
  it('is nobody while mainnet is closed in the code, whatever is set', async () => {
    for (const closed of [{ status: 'prelaunch' }, { exchange: null }]) {
      h.mainnet = { status: 'live', local: false, exchange: '0xe5', ...closed };
      expect(exchangeUrl()).toBeNull(); await expect(askExchange('rules')).rejects.toThrow('closed');
    }
    expect(fetched).not.toHaveBeenCalled();
  });
  it('that is not named yet does not answer, which is not the same as an order it does not know', async () => {
    set('', ''); vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
    const { GET, POST } = await import('@/app/api/exchange/[...path]/route'); const at = (path: string[]) => ({ params: Promise.resolve({ path }) });
    for (const answer of [await GET(new Request('https://x.test/api/exchange/rules'), at(['rules'])), await POST(new Request('https://x.test/api/exchange/orders', { method: 'POST', body: '{}' }), at(['orders']))]) expect([answer.status, await answer.json()]).toEqual([503, { error: 'exchange_unavailable' }]);
    expect((await GET(new Request('https://x.test/api/exchange/work'), at(['work']))).status).toBe(404);
    h.mainnet = { status: 'prelaunch', local: false, exchange: null }; expect((await GET(new Request('https://x.test/api/exchange/rules'), at(['rules']))).status).toBe(404);
  });
  it('needs both settings, and an address that is nothing but a host', () => {
    for (const url of [undefined, '', 'x', 'http://exchange.example', 'https://user:pw@exchange.example', 'https://exchange.example/path', 'https://exchange.example/?a=1', 'https://exchange.example/#a', 'ftp://exchange.example']) { set(url, SECRET); expect(exchangeUrl(), String(url)).toBeNull(); }
    for (const secret of [undefined, '', 'k'.repeat(31), `${'k'.repeat(40)} x`, `${'k'.repeat(40)}\nx`, 'ä'.repeat(40)]) { set(URL_THERE, secret); expect(exchangeUrl(), String(secret)).toBeNull(); }
    set(`${URL_THERE}/`, ` ${SECRET} `); expect(exchangeUrl()).toBe(URL_THERE);
  });
  it('names neither the address nor the secret in an error or a log', async () => {
    fetched.mockRejectedValue(new TypeError(`fetch failed ${URL_THERE} Bearer ${SECRET}`));
    const error = await askExchange('rules').catch((e) => e); expect(error).toBeInstanceOf(ExchangeUnavailable);
    expect(await exchangeForConsole()).toEqual({ markets: null, health: null });
    // A wrong secret is our own fault and no answer for a visitor.
    fetched.mockImplementation(async () => Response.json({ error: 'unauthorized' }, { status: 401 }));
    await expect(askExchange('rules')).rejects.toThrow('unauthorized');
    const said = `${error.message} ${JSON.stringify(log.mock.calls)}`; expect(said).not.toContain('exchange.example'); expect(said).not.toContain(SECRET);
  });
  it('gets no secret on the private chain of this computer', async () => {
    vi.stubEnv('NODE_ENV', 'development'); vi.stubEnv('NEXT_PUBLIC_EXCHANGE_LOCAL', 'true'); vi.stubEnv('EXCHANGE_LOCAL_URL', 'http://127.0.0.1:8797');
    expect(exchangeUrl()).toBe('http://127.0.0.1:8797'); await askExchange('rules');
    expect(fetched.mock.calls[0][0]).toBe('http://127.0.0.1:8797/v1/rules'); expect(JSON.stringify(fetched.mock.calls[0][1])).not.toContain('Bearer');
  });
});

it('both settings are read in one file of the server, which no browser code takes in', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => { const path = join(dir, name); return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path.replaceAll('\\', '/')] : []; });
  const sources = [...files('src').filter((f) => !f.includes('__tests__')).map((f) => [f, readFileSync(f, 'utf8')]), ['next.config.mjs', readFileSync('next.config.mjs', 'utf8')]];
  expect(sources.filter(([, code]) => /EXCHANGE_SITE_SECRET|\bEXCHANGE_URL\b/.test(code)).map(([f]) => f)).toEqual(['src/lib/exchange/server.ts']);
  expect(sources.filter(([, code]) => /^\s*['"]use client/.test(code) && /exchange\/server['"]/.test(code)).map(([f]) => f)).toEqual([]);
  const example = readFileSync('.env.example', 'utf8'); expect(example).toMatch(/^EXCHANGE_URL=$/m); expect(example).toMatch(/^EXCHANGE_SITE_SECRET=$/m);
});
