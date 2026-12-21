import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ADDR = '0x00000000000000000000000000000000000000f1';
const reads = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));
const publicClient = vi.hoisted(() => ({
  getChainId: vi.fn(async () => 5042002), // Arc Testnet, matching the mocked cron network
  readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
    if (!(functionName in reads.values)) throw new Error(`unexpected read ${functionName}`);
    const v = reads.values[functionName];
    return typeof v === 'function' ? (v as () => unknown)() : v;
  }),
  waitForTransactionReceipt: vi.fn(async () => ({ status: 'success', blockNumber: 1n, logs: [{ data: '0x', topics: [] }] })),
}));
const wallet = vi.hoisted(() => ({ writeContract: vi.fn(), lastMarketId: '' }));

vi.mock('viem', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createWalletClient: () => wallet,
  decodeEventLog: () => ({ eventName: 'MarketCreatedV2_1', args: { marketId: wallet.lastMarketId, market: ADDR } }),
}));
vi.mock('viem/accounts', () => ({ privateKeyToAccount: () => ({ address: '0x00000000000000000000000000000000000000aa' }) }));
vi.mock('@/lib/contracts', async (importOriginal) => ({ ...(await importOriginal<object>()), publicClient }));
vi.mock('@/lib/cron-auth', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authorizeCronRequest: () => ({ ok: true, secret: 's', network: 'testnet' }),
}));
vi.mock('@/lib/v2-creation-target', async () => {
  const { ARCSIGNAL_FACTORY_V2_1_ABI } = await import('@/lib/contracts-v2_1');
  return {
    creationTarget: () => ({
      generation: 'v2.1', address: ADDR, abi: ARCSIGNAL_FACTORY_V2_1_ABI, createdEvent: 'MarketCreatedV2_1',
      timing: (close: bigint) => ({ liveness: 7_200n, voidAfter: close + 999_999n, extraParams: { tradingCutoff: 900n } }),
    }),
  };
});
vi.mock('@/lib/v2-settlement-readiness', async (importOriginal) => ({
  ...(await importOriginal<object>()), checkV2SettlementReady: async () => ({ ready: true }),
}));
const coin = (symbol: string, price: number) => ({
  id: symbol.toLowerCase(), symbol, current_price: price, price_source: 'coingecko', price_observed_at: Math.floor(Date.now() / 1000),
  price_change_percentage_24h: 1, market_cap: 1, total_volume: 1, high_24h: price, low_24h: price,
});
const COINS = [coin('btc', 90_000), coin('eth', 3_000), coin('sol', 150), coin('xrp', 2), coin('sui', 4), coin('avax', 30)];
vi.mock('@/lib/coingecko', () => ({ fetchCryptoMarkets: async () => COINS, fetchFreshCryptoPrices: async () => COINS }));
vi.mock('@/lib/gemini', () => ({
  generateCryptoAnalysis: async () => ({ prediction: 'YES', probability: 60, confidence: 70 }),
  generateFootballAnalysis: vi.fn(),
}));
vi.mock('@/lib/apifootball', () => ({ fetchUpcomingFixtures: async () => [] }));
vi.mock('@/lib/indexed-markets', () => ({ upsertGeneratedMarketIndex: vi.fn() }));
vi.mock('@/lib/market-source', () => ({ clearChainMarketSnapshotCache: vi.fn() }));
vi.mock('@/lib/markets', () => ({ clearMarketCache: vi.fn() }));

import { POST } from '@/app/api/cron/generate/route';

const env = { ...process.env };
const call = (query = '') => POST(new Request(`http://localhost/api/cron/generate${query}`, { method: 'POST' }));
const writes = (fn: string) => wallet.writeContract.mock.calls.map((c) => c[0]).filter((a) => a.functionName === fn);

function setReads(over: Partial<Record<string, unknown>> = {}) {
  reads.values = {
    MARKET_CREATOR_ROLE: '0x' + '11'.repeat(32), hasRole: true, MIN_INITIAL_LIQUIDITY: 1_000n, maxInitialLiquidity: 1_000_000_000n,
    balanceOf: 100_000_000n, allowance: 0n, ...over,
  };
}

beforeEach(() => {
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => { fn(); return 0; }) as never);
  Object.assign(process.env, { ENABLE_MARKET_AUTOMATION: 'true', RESOLVER_PRIVATE_KEY_TESTNET: '0x' + 'ab'.repeat(32) });
  delete process.env.ARCSIGNAL_V2_CRYPTO_INITIAL_LIQUIDITY_USDC;
  delete process.env.ARCSIGNAL_CRYPTO_LAUNCH_SET;
  setReads();
  publicClient.readContract.mockClear();
  wallet.writeContract.mockReset();
  wallet.writeContract.mockImplementation(async (a: { functionName: string; args: unknown[] }) => {
    if (a.functionName === 'createMarket') wallet.lastMarketId = (a.args[0] as { marketId: string }).marketId;
    return '0x' + 'cd'.repeat(32);
  });
});
afterEach(() => { vi.restoreAllMocks(); process.env = { ...env }; });

describe('generate: launch set', () => {
  it('makes exactly BTC, ETH and SOL, each with a 1-day and a 7-day question', async () => {
    process.env.ARCSIGNAL_CRYPTO_LAUNCH_SET = 'true';
    const body = await (await call()).json();
    expect(body.errors).toEqual([]);
    expect(body.created).toHaveLength(6);
    const params = writes('createMarket').map((w) => w.args[0]);
    expect(params).toHaveLength(6);
    const ids = new Set(params.map((p) => String(p.metadataURI).replace(/-\d+$/, '').replace('arcsignal://v2/markets/', '')));
    expect(ids).toEqual(new Set(['BTC-PRICE-24h', 'BTC-PRICE-7d', 'ETH-PRICE-24h', 'ETH-PRICE-7d', 'SOL-PRICE-24h', 'SOL-PRICE-7d']));
    const now = Math.floor(Date.now() / 1000);
    const spans = params.map((p) => Number(p.closeTime) - now);
    expect(spans.filter((s) => Math.abs(s - 86_400) < 120)).toHaveLength(3);
    expect(spans.filter((s) => Math.abs(s - 604_800) < 120)).toHaveLength(3);
  });

  it('is off by default: the old default (5m for all six coins) is unchanged, and "all" still excludes 7d', async () => {
    const body = await (await call()).json();
    expect(body.created).toHaveLength(6);
    expect(writes('createMarket').every((w) => String(w.args[0].metadataURI).includes('-PRICE-5m-'))).toBe(true);
    wallet.writeContract.mockClear();
    const all = await (await call('?timeframe=all')).json();
    expect(all.created).toHaveLength(30);
  });
});

describe('generate: crypto starting liquidity', () => {
  it('is off by default: no liquidity, no balance reads, no approve', async () => {
    process.env.ARCSIGNAL_CRYPTO_LAUNCH_SET = 'true';
    await call();
    expect(writes('createMarket').every((w) => w.args[0].initialLiquidity === 0n)).toBe(true);
    expect(writes('approve')).toHaveLength(0);
    const names = publicClient.readContract.mock.calls.map((c) => c[0].functionName);
    expect(names).not.toContain('balanceOf');
    expect(names).not.toContain('maxInitialLiquidity');
  });

  it('seeds 5 USDC into each market with one approve covering the whole set', async () => {
    Object.assign(process.env, { ARCSIGNAL_CRYPTO_LAUNCH_SET: 'true', ARCSIGNAL_V2_CRYPTO_INITIAL_LIQUIDITY_USDC: '5' });
    let allowance = 0n;
    setReads({ allowance: () => allowance });
    wallet.writeContract.mockImplementation(async (a: { functionName: string; args: unknown[] }) => {
      if (a.functionName === 'approve') allowance = a.args[1] as bigint;
      if (a.functionName === 'createMarket') wallet.lastMarketId = (a.args[0] as { marketId: string }).marketId;
      return '0x' + 'cd'.repeat(32);
    });
    const body = await (await call()).json();
    expect(body.created).toHaveLength(6);
    expect(writes('createMarket').every((w) => w.args[0].initialLiquidity === 5_000_000n)).toBe(true);
    expect(writes('approve')).toHaveLength(1);
    expect(writes('approve')[0].args).toEqual([ADDR, 30_000_000n]);
    const names = publicClient.readContract.mock.calls.map((c) => c[0].functionName);
    expect(names.filter((n) => n === 'maxInitialLiquidity')).toHaveLength(1);
  });

  it.each(['abc', '-1', '1.2345678', '0.001', '2000'])('refuses an invalid setting (%s), never falls back to 0', async (value) => {
    Object.assign(process.env, { ARCSIGNAL_V2_CRYPTO_INITIAL_LIQUIDITY_USDC: value });
    const res = await call();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain('ARCSIGNAL_V2_CRYPTO_INITIAL_LIQUIDITY_USDC');
    expect(wallet.writeContract).not.toHaveBeenCalled();
  });

  it('refuses when above the factory maxInitialLiquidity on chain, before any transaction', async () => {
    Object.assign(process.env, { ARCSIGNAL_V2_CRYPTO_INITIAL_LIQUIDITY_USDC: '5' });
    setReads({ maxInitialLiquidity: 2_000_000n });
    const res = await call();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain('maxInitialLiquidity');
    expect(wallet.writeContract).not.toHaveBeenCalled();
  });

  it('skips a market when the balance is below liquidity plus the gas reserve, and sends nothing for it', async () => {
    Object.assign(process.env, { ARCSIGNAL_V2_CRYPTO_INITIAL_LIQUIDITY_USDC: '5' });
    setReads({ balanceOf: 5_000_000n });
    const body = await (await call()).json();
    expect(body.created).toHaveLength(0);
    expect(body.skipped).toHaveLength(6);
    expect(wallet.writeContract).not.toHaveBeenCalled();
  });

  it('a failed approve skips that market only; the next market tries again', async () => {
    Object.assign(process.env, { ARCSIGNAL_CRYPTO_LAUNCH_SET: 'true', ARCSIGNAL_V2_CRYPTO_INITIAL_LIQUIDITY_USDC: '5' });
    let allowance = 0n;
    let approves = 0;
    setReads({ allowance: () => allowance });
    wallet.writeContract.mockImplementation(async (a: { functionName: string; args: unknown[] }) => {
      if (a.functionName === 'approve') {
        approves += 1;
        if (approves === 1) throw new Error('rpc down');
        allowance = a.args[1] as bigint;
      }
      if (a.functionName === 'createMarket') wallet.lastMarketId = (a.args[0] as { marketId: string }).marketId;
      return '0x' + 'cd'.repeat(32);
    });
    const body = await (await call()).json();
    expect(body.skipped).toHaveLength(1);
    expect(body.skipped[0]).toContain('approve not confirmed');
    expect(body.created).toHaveLength(5);
  });
});
