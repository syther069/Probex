import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exchangeLocal } from '@/lib/exchange/local';
import { exchangeUrl } from '@/lib/exchange/server';
import { LOCAL_CHAIN } from '@/lib/exchange/local';
import { buildNetworkRegistry, MAINNET_EXCHANGE, pagesOpen } from '@/lib/networks';
import { closed } from './fixtures/closed';

const URL_HERE = 'http://127.0.0.1:8797';
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'true');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.doUnmock('@/lib/networks'); vi.resetModules(); });

describe('who the mainnet pages ask, closed and open', () => {
  it('a local copy is only for the development server, with the setting, on this computer', () => {
    const open = (nodeEnv: string, flag: string | undefined, url: string | undefined) => {
      vi.stubEnv('NODE_ENV', nodeEnv); vi.stubEnv('NEXT_PUBLIC_EXCHANGE_LOCAL', flag); vi.stubEnv('EXCHANGE_LOCAL_URL', url);
      return [exchangeLocal(), exchangeUrl()];
    };
    expect(open('development', 'true', URL_HERE)).toEqual([true, URL_HERE]);
    expect(open('development', 'true', 'http://localhost:8797/')).toEqual([true, 'http://localhost:8797']);
    for (const nodeEnv of ['production', 'test']) expect(open(nodeEnv, 'true', URL_HERE)).toEqual([false, null]);
    expect(open('development', undefined, URL_HERE)).toEqual([false, null]);
    for (const url of ['https://exchange.example', 'http://127.0.0.1.example:1', 'http://user:pw@127.0.0.1:1', 'http://10.0.0.1', 'ftp://127.0.0.1', 'x', '', undefined]) {
      expect(open('development', 'true', url)[1], String(url)).toBeNull();
    }
  });

  it('a server elsewhere is asked only while mainnet is open, and only with its address and secret', async () => {
    vi.stubEnv('EXCHANGE_URL', 'https://exchange.example'); vi.stubEnv('EXCHANGE_SITE_SECRET', 's'.repeat(40)); vi.stubEnv('NEXT_PUBLIC_EXCHANGE_LOCAL', undefined);
    for (const nodeEnv of ['production', 'development', 'test']) { vi.stubEnv('NODE_ENV', nodeEnv); expect(exchangeUrl()).toBe('https://exchange.example'); }
    vi.stubEnv('EXCHANGE_SITE_SECRET', ''); expect(exchangeUrl()).toBeNull();
    vi.stubEnv('EXCHANGE_SITE_SECRET', 's'.repeat(40));
    vi.resetModules(); vi.doMock('@/lib/networks', closed);
    expect((await import('@/lib/exchange/server')).exchangeUrl()).toBeNull();
  });

  it('the state is in the code and the same for everybody; a local copy never points at the real chain', () => {
    const open = buildNetworkRegistry({ activeNetwork: 'testnet' }).mainnet;
    const local = buildNetworkRegistry({ activeNetwork: 'testnet', exchangeLocal: true, rpcUrlMainnet: 'https://rpc.example' });
    expect([open.status, open.local, pagesOpen(open), open.chainId, open.source]).toEqual(['live', false, true, 5042, 'exchange']);
    expect(pagesOpen({ status: 'prelaunch', local: false })).toBe(false);
    expect([local.mainnet.local, pagesOpen(local.mainnet)]).toEqual([true, true]);
    // Never the real chain or the real exchange, whatever else is set.
    expect([local.mainnet.chainId, local.mainnet.chain.id, local.mainnet.rpcUrl]).toEqual([31337, 31337, 'http://127.0.0.1:8545']);
    expect(local.testnet).toMatchObject({ chainId: 5042002, local: false, source: 'contracts', status: 'live' });
  });

  it('asks nobody while it is closed: no page, no list, no route', async () => {
    vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('NEXT_PUBLIC_EXCHANGE_LOCAL', 'true'); vi.stubEnv('EXCHANGE_LOCAL_URL', URL_HERE);
    vi.stubEnv('EXCHANGE_URL', 'https://exchange.example'); vi.stubEnv('EXCHANGE_SITE_SECRET', 's'.repeat(40));
    const fetched = vi.fn(); vi.stubGlobal('fetch', fetched);
    vi.resetModules(); vi.doMock('@/lib/networks', closed);
    const { marketScope } = await import('@/lib/market-scope');
    const { getPublicMarkets } = await import('@/lib/public-market-source');
    const scope = marketScope('mainnet');
    expect(scope).toMatchObject({ version: 'exchange', live: false });
    expect(await getPublicMarkets(scope)).toEqual([]);
    const { GET, POST } = await import('@/app/api/exchange/[...path]/route');
    const params = { params: Promise.resolve({ path: ['rules'] }) };
    expect((await GET(new Request('https://x.test/api/exchange/rules'), params)).status).toBe(404);
    expect((await POST(new Request('https://x.test/api/exchange/orders', { method: 'POST', body: '{}' }), { params: Promise.resolve({ path: ['orders'] }) })).status).toBe(404);
    expect(fetched).not.toHaveBeenCalled();
  });

  it('gives the browser its half only from the development server', async () => {
    const config = (await import('../../next.config.mjs')).default as (phase: string) => { env?: Record<string, string>; headers: () => Promise<{ headers: { key: string; value: string }[] }[]> };
    vi.stubEnv('EXCHANGE_LOCAL_URL', URL_HERE);
    const csp = async (phase: string) => (await config(phase).headers())[0].headers.find((h) => h.key === 'Content-Security-Policy')!.value;
    expect(config('phase-development-server').env).toEqual({ NEXT_PUBLIC_EXCHANGE_LOCAL: 'true' });
    expect(await csp('phase-development-server')).toContain('http://127.0.0.1:8545');
    for (const phase of ['phase-production-build', 'phase-production-server']) {
      expect(config(phase).env, phase).toBeUndefined();
      expect(await csp(phase), phase).not.toContain('127.0.0.1');
    }
    vi.stubEnv('EXCHANGE_LOCAL_URL', '');
    expect(config('phase-development-server').env).toBeUndefined();
    expect(await csp('phase-development-server')).not.toContain('127.0.0.1');
  });

  it('an open mainnet without a server says so, and does not look empty', async () => {
    vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('EXCHANGE_URL', ''); vi.stubEnv('EXCHANGE_SITE_SECRET', '');
    const fetched = vi.fn(); vi.stubGlobal('fetch', fetched);
    vi.resetModules();
    const { marketScope } = await import('@/lib/market-scope');
    const { getPublicMarkets } = await import('@/lib/public-market-source');
    await expect(getPublicMarkets(marketScope('mainnet'))).rejects.toThrow();
    const { GET } = await import('@/app/api/exchange/[...path]/route');
    const answer = await GET(new Request('https://x.test/api/exchange/rules'), { params: Promise.resolve({ path: ['rules'] }) });
    expect(answer.status).toBe(503);
    expect(fetched).not.toHaveBeenCalled();
  });

  it('orders are signed for the exchange in the code, for none while it is closed, and the local copy has its own', async () => {
    expect(buildNetworkRegistry({ activeNetwork: 'testnet' }).mainnet.exchange).toBe(MAINNET_EXCHANGE);
    expect(buildNetworkRegistry({ activeNetwork: 'testnet', exchangeLocal: true }).mainnet.exchange).toBe(LOCAL_CHAIN.exchange);
    // The program that makes the private chain stops when its exchange is somewhere else.
    expect(readFileSync('mainnet/server/examples/local.rs', 'utf8')).toContain(`address!("${LOCAL_CHAIN.exchange}")`);
    vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('NEXT_PUBLIC_EXCHANGE_LOCAL', 'true'); vi.stubEnv('EXCHANGE_LOCAL_URL', URL_HERE);
    vi.resetModules();
    const { tradeNetwork } = await import('@/lib/trade-network');
    expect(tradeNetwork('mainnet')).toMatchObject({ version: 'exchange', live: true, local: false, exchange: MAINNET_EXCHANGE });
    expect(tradeNetwork('testnet').exchange).toBeNull();
    vi.resetModules(); vi.doMock('@/lib/networks', closed);
    expect((await import('@/lib/trade-network')).tradeNetwork('mainnet')).toMatchObject({ version: 'exchange', live: false, exchange: null });
  });

  it('the Rust server is in the same state', () => {
    expect(readFileSync('mainnet/server/src/config.rs', 'utf8')).toContain('pub const MAINNET_OPEN: bool = true;');
    expect(buildNetworkRegistry({ activeNetwork: 'testnet' }).mainnet.status).toBe('live');
  });
});
