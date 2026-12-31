import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Mainnet with V3 contracts instead of the exchange, live or in prelaunch. No page shows them today. The real registry fixes mainnet to prelaunch in code. */
const net = vi.hoisted(() => ({ status: 'live' as 'live' | 'prelaunch', factory: '0x00000000000000000000000000000000000000f3' as string | null }));
vi.mock('@/lib/networks', async (original) => {
  const real = await original<typeof import('@/lib/networks')>();
  const mainnet = () => ({ ...real.NETWORKS.mainnet, status: net.status, source: 'contracts' as const, markets: { ...real.NETWORKS.mainnet.markets, factory: net.factory } });
  return {
    ...real,
    NETWORKS: { testnet: real.NETWORKS.testnet, get mainnet() { return mainnet(); } },
    getNetwork: (id: 'testnet' | 'mainnet') => (id === 'mainnet' ? mainnet() : real.NETWORKS.testnet),
  };
});

const db = vi.hoisted(() => ({ opened: [] as (string | undefined)[], rows: [] as unknown[][], queries: [] as { text: string; values: unknown[] }[], fail: false }));
vi.mock('@/lib/db', () => ({
  getSql: (network?: string) => {
    db.opened.push(network);
    return async (strings: TemplateStringsArray, ...values: unknown[]) => {
      db.queries.push({ text: strings.join('?'), values });
      if (db.fail) throw new Error('down');
      return db.rows.shift() ?? [];
    };
  },
}));
const v1 = vi.hoisted(() => ({ chain: vi.fn(), index: vi.fn() }));
vi.mock('@/lib/markets', async (original) => ({ ...await original<object>(), getSingleMarketFromChain: v1.chain }));
vi.mock('@/lib/indexed-markets', async (original) => ({ ...await original<object>(), getIndexedMarketById: v1.index }));
// `cache` exists only in the React build Next.js uses on the server.
vi.mock('react', async (original) => ({ ...await original<object>(), cache: <T,>(fn: T) => fn }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => ({ value: 'mainnet' }) }) }));
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('NOT_FOUND'); }, redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); },
  useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/app/market/[id]/MarketDetailClient', () => ({ default: () => null }));

import { marketScope } from '@/lib/market-scope';
import { getPublicMarkets } from '@/lib/public-market-source';
import MarketPage, { generateMetadata } from '@/app/market/[id]/page';
import MarketsPage from '@/app/markets/page';
import { GET as listMarkets } from '@/app/api/markets/route';
import { GET as marketSignals } from '@/app/api/markets/[id]/signals/route';

const ID = `0x${'ab'.repeat(32)}`;
const params = { params: Promise.resolve({ id: ID }) };
const row = {
  chain_id: '5042', market_id: ID, market_address: `0x${'1'.repeat(40)}`, amm_address: `0x${'2'.repeat(40)}`,
  protocol_version: 2, metadata_schema_version: 1, category_id: 1, category_version: 1, oracle_policy_id: 1, oracle_policy_version: 1, fee_version: 1,
  outcome: null, oracle_request_key: null, resolution_requested_at: null, closed_early_at: null, updated_at: '2026-12-23T00:00:00Z',
  liveness: '7200', void_after: '2000187200', close_time: '2000000000', trading_cutoff: '900', market_state: 'OPEN', oracle_state: 'NONE', collateral_liability: '25000000', updated_block: '9', created_block: '1',
};
const display = { market_id: ID, question: 'Will BTC close above $100,000?', category: 'CRYPTO', analysis_json: {} };

beforeEach(() => {
  Object.assign(net, { status: 'live', factory: '0x00000000000000000000000000000000000000f3' });
  Object.assign(db, { opened: [], rows: [], queries: [], fail: false });
  v1.chain.mockReset(); v1.index.mockReset();
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'true');
});
afterEach(() => vi.unstubAllEnvs());

describe('marketScope', () => {
  it('sends a V3 network to its own database and chain, and V2.1 to the single database it always used', () => {
    const mainnet = marketScope('mainnet');
    expect(mainnet).toMatchObject({ version: 'v3', chainId: 5042, enabled: true, live: true });
    mainnet.sql();
    marketScope('testnet').sql();
    expect(db.opened).toEqual(['mainnet', undefined]);
  });

  it('is off without a V3 factory, and closed in prelaunch: nothing is read', async () => {
    net.factory = null;
    expect(await getPublicMarkets(marketScope('mainnet'))).toEqual([]);
    Object.assign(net, { factory: '0x00000000000000000000000000000000000000f3', status: 'prelaunch' });
    expect(await getPublicMarkets(marketScope('mainnet'))).toEqual([]);
    expect(db.opened).toEqual([]);
  });
});

describe('a mainnet request reads only mainnet data', () => {
  const onlyMainnet = () => {
    expect(db.opened.length).toBeGreaterThan(0);
    expect(new Set(db.opened)).toEqual(new Set(['mainnet']));
    expect(v1.chain).not.toHaveBeenCalled();
    expect(v1.index).not.toHaveBeenCalled();
  };

  it('the market list', async () => {
    db.rows = [[row], [display]];
    const [market] = await getPublicMarkets(marketScope('mainnet'));
    expect(market).toMatchObject({ marketId: ID, network: 'mainnet', question: display.question });
    onlyMainnet();
    expect(db.queries[0].values.map(String)).toContain('5042');
  });

  it('the list page', async () => {
    await MarketsPage();
    onlyMainnet();
  });

  it('the market page, and a market of testnet is never shown as one of mainnet: the visitor is sent to testnet', async () => {
    db.rows = [[row], [display]];
    await MarketPage(params);
    onlyMainnet();
    db.rows = [[row], [display]];
    expect((await generateMetadata(params)).alternates?.canonical).toContain(`/market/${ID}?network=mainnet`);
    db.opened = [];
    const missing = { params: Promise.resolve({ id: `0x${'cd'.repeat(32)}` }) };
    expect((await generateMetadata(missing)).title).toBe('Market not found | Probex');
    onlyMainnet();
    await expect(MarketPage(missing)).rejects.toThrow('NOT_FOUND');
    v1.index.mockResolvedValue({ marketId: 'x' });
    await expect(MarketPage(missing)).rejects.toThrow(`REDIRECT /market/0x${'cd'.repeat(32)}?network=testnet`);
  });

  it('says it failed, not that the market does not exist, when the mainnet database is down', async () => {
    db.fail = true;
    await expect(MarketPage(params)).rejects.toThrow('down');
    onlyMainnet();
  });

  it('shows no market in prelaunch and opens no database', async () => {
    net.status = 'prelaunch';
    // Not a 404: the visitor may have opened a testnet link in mainnet mode, and gets the prelaunch panel.
    expect(await MarketPage(params)).toBeNull();
    expect(await generateMetadata(params)).toMatchObject({ title: 'Arc mainnet | Probex' });
    expect(await MarketsPage()).toBeNull();
    expect(db.opened).toEqual([]);
  });

  it('the API lists, by ?network= only', async () => {
    await listMarkets(new Request('https://x.test/api/markets?network=mainnet') as never);
    await marketSignals(new Request(`https://x.test/api/markets/${ID}/signals?network=mainnet`), params);
    onlyMainnet();
    db.opened = [];
    await listMarkets(new Request('https://x.test/api/markets') as never);
    await marketSignals(new Request(`https://x.test/api/markets/${ID}/signals`), params);
    expect(new Set(db.opened)).toEqual(new Set([undefined]));
  });
});
