import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exchangeLocal } from '@/lib/exchange/local';
import { exchangeUrl } from '@/lib/exchange/server';
import { LOCAL_CHAIN } from '@/lib/exchange/local';
import { buildNetworkRegistry, MAINNET_EXCHANGE, pagesOpen } from '@/lib/networks';

const URL_HERE = 'http://127.0.0.1:8797';
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'true');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

describe('mainnet stays closed', () => {
  it('opens only for the development server, with the setting, on this computer', () => {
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

  it('asks no server elsewhere either, even with its address and secret set', () => {
    vi.stubEnv('EXCHANGE_URL', 'https://exchange.example'); vi.stubEnv('EXCHANGE_SITE_SECRET', 's'.repeat(40)); vi.stubEnv('NEXT_PUBLIC_EXCHANGE_LOCAL', undefined);
    for (const nodeEnv of ['production', 'development', 'test']) { vi.stubEnv('NODE_ENV', nodeEnv); expect(exchangeUrl()).toBeNull(); }
  });

  it('keeps the status in prelaunch even then, so the console and the jobs stay closed', () => {
    const closed = buildNetworkRegistry({ activeNetwork: 'testnet' }).mainnet;
    const local = buildNetworkRegistry({ activeNetwork: 'testnet', exchangeLocal: true, rpcUrlMainnet: 'https://rpc.example' });
    expect([closed.status, closed.local, pagesOpen(closed), closed.chainId, closed.source]).toEqual(['prelaunch', false, false, 5042, 'exchange']);
    expect([local.mainnet.status, local.mainnet.local, pagesOpen(local.mainnet)]).toEqual(['prelaunch', true, true]);
    // Never the real chain, whatever else is set.
    expect([local.mainnet.chainId, local.mainnet.chain.id, local.mainnet.rpcUrl]).toEqual([31337, 31337, 'http://127.0.0.1:8545']);
    expect(local.testnet).toMatchObject({ chainId: 5042002, local: false, source: 'contracts', status: 'live' });
  });

  it('asks nobody while it is closed: no page, no list, no route', async () => {
    vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('NEXT_PUBLIC_EXCHANGE_LOCAL', 'true'); vi.stubEnv('EXCHANGE_LOCAL_URL', URL_HERE);
    const fetched = vi.fn(); vi.stubGlobal('fetch', fetched);
    vi.resetModules();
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

  it('has no exchange address, so nothing can be signed or sent, and the local copy has its own in the code', async () => {
    expect(MAINNET_EXCHANGE).toBeNull();
    expect(buildNetworkRegistry({ activeNetwork: 'testnet' }).mainnet.exchange).toBeNull();
    expect(buildNetworkRegistry({ activeNetwork: 'testnet', exchangeLocal: true }).mainnet.exchange).toBe(LOCAL_CHAIN.exchange);
    // The program that makes the private chain stops when its exchange is somewhere else.
    expect(readFileSync('mainnet/server/examples/local.rs', 'utf8')).toContain(`address!("${LOCAL_CHAIN.exchange}")`);
    vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('NEXT_PUBLIC_EXCHANGE_LOCAL', 'true'); vi.stubEnv('EXCHANGE_LOCAL_URL', URL_HERE);
    vi.resetModules();
    const { tradeNetwork } = await import('@/lib/trade-network');
    expect(tradeNetwork('mainnet')).toMatchObject({ version: 'exchange', live: false, exchange: null });
    expect(tradeNetwork('testnet').exchange).toBeNull();
  });

  it('is closed in the Rust server too', () => {
    expect(readFileSync('mainnet/server/src/config.rs', 'utf8')).toContain('pub const MAINNET_OPEN: bool = false;');
  });
});
