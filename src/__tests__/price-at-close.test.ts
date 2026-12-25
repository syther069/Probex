import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rows: [] as unknown[], observation: null as unknown, crossCheck: null as unknown, attempt: vi.fn(), store: vi.fn() }));
vi.mock('@/lib/db', () => ({ getSql: () => () => Promise.resolve(m.rows) }));
vi.mock('@/lib/v2-settlement-store', () => ({
  getCloseObservation: async () => m.observation, getCrossCheck: async () => m.crossCheck, storeCloseObservation: m.store, recordSettlementAttempt: m.attempt,
}));

import { priceResult, recordPriceProposal } from '@/lib/admin/price-result';
import { fetchPriceAtClose } from '@/lib/coingecko';
import { fetchSecondPrice } from '@/lib/admin/second-price';

const CLOSE = 1_798_070_400;
const ID = `0x${'cd'.repeat(32)}`;
const oracle = {
  version: 2, settlementModel: 'ai-agreement-v1', provider: 'coingecko', symbol: 'BTC', targetPrice: 45_000, comparator: 'gte',
  resolutionTimestamp: CLOSE, maxObservationDelaySeconds: 300,
};
const fetchMock = vi.fn();
/** Coinbase's one-minute candles as [time, low, high, open, close, volume]. By default it opens at the price CoinGecko gives. */
let candles: (() => Response) | null = null;
const coinbase = (...rows: [number, number][]) => { candles = () => new Response(JSON.stringify(rows.map(([t, open]) => [t, open - 9, open + 9, open, open + 5, 1]))); };
const answers = (coingecko: () => Response, price: number) => fetchMock.mockImplementation(async (url: string) => (
  String(url).includes('coinbase.com') ? (candles ?? (() => new Response(JSON.stringify([[CLOSE, price, price, price, price, 1]]))))() : coingecko()));
const points = (...prices: [number, number][]) => answers(() => new Response(JSON.stringify({ prices: prices.map(([s, p]) => [s * 1000, p]) })), prices[0]?.[1] ?? 1);
const asked = (host: string) => fetchMock.mock.calls.filter(([url]) => String(url).includes(host)).length;

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('ENABLE_PRICE_CROSS_CHECK', '');
  fetchMock.mockReset();
  candles = null;
  Object.assign(m, { rows: [{ analysis_json: { oracle } }], observation: null, crossCheck: null });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('CoinGecko price at close', () => {
  it('is the first price at or after close, inside the policy window, whatever the order', async () => {
    points([CLOSE + 290, 3], [CLOSE - 1, 1], [CLOSE + 5, 2], [CLOSE + 301, 4]);
    expect(await fetchPriceAtClose('btc', CLOSE, 300)).toEqual({ price: 2, observedAt: CLOSE + 5 });
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe('/api/v3/coins/bitcoin/market_chart/range');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ vs_currency: 'usd', from: String(CLOSE), to: String(CLOSE + 300) });
  });
  it('is null when no price falls in the window, and never the nearest one', async () => {
    points([CLOSE - 1, 1], [CLOSE + 301, 4]);
    expect(await fetchPriceAtClose('BTC', CLOSE, 300)).toBeNull();
    points();
    expect(await fetchPriceAtClose('BTC', CLOSE, 300)).toBeNull();
  });
  it('ignores malformed points, and throws on an error answer or an unknown coin', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ prices: [[CLOSE * 1000, null], ['x', 1], [CLOSE * 1000 + 1000, -5], [CLOSE * 1000 + 2000, 7]] })));
    expect(await fetchPriceAtClose('BTC', CLOSE, 300)).toEqual({ price: 7, observedAt: CLOSE + 2 });
    fetchMock.mockResolvedValue(new Response('{}', { status: 429 }));
    await expect(fetchPriceAtClose('BTC', CLOSE, 300)).rejects.toThrow(/429/);
    await expect(fetchPriceAtClose('NOPE', CLOSE, 300)).rejects.toThrow(/NOPE/);
  });
});

describe('the second price', () => {
  it('is the opening price of the first one-minute candle at or after close, inside the window', async () => {
    points([CLOSE, 1]);
    coinbase([CLOSE + 120, 3], [CLOSE + 60, 2], [CLOSE - 60, 1], [CLOSE + 360, 4]);
    expect(await fetchSecondPrice('btc', CLOSE, 300)).toEqual({ price: 2, observedAt: CLOSE + 60, sourceUrl: 'https://exchange.coinbase.com/trade/BTC-USD' });
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe('https://api.exchange.coinbase.com/products/BTC-USD/candles');
    expect(Object.fromEntries(url.searchParams)).toEqual({ granularity: '60', start: '2026-12-24T00:00:00.000Z', end: '2026-12-24T00:05:00.000Z' });
  });
  it('is null without a candle in the window, and throws on an error answer or a symbol that is not one', async () => {
    points([CLOSE, 1]);
    coinbase([CLOSE - 60, 1], [CLOSE + 360, 4]);
    expect(await fetchSecondPrice('BTC', CLOSE, 300)).toBeNull();
    candles = () => new Response('{"message":"NotFound"}', { status: 404 });
    await expect(fetchSecondPrice('BTC', CLOSE, 300)).rejects.toThrow(/404/);
    await expect(fetchSecondPrice('../x', CLOSE, 300)).rejects.toThrow(/symbol/);
  });
});

describe('the result of a price market', () => {
  const at = (now = CLOSE + 3_600) => priceResult(ID, CLOSE, now);
  it('is YES at or above the target and NO below it', async () => {
    points([CLOSE, 45_000]);
    expect(await at()).toMatchObject({ symbol: 'BTC', targetPrice: 45_000, observation: { provider: 'coingecko', price: 45_000, observedAt: CLOSE }, decision: { action: 'propose', questionResult: 'YES' } });
    points([CLOSE, 44_999.99]);
    expect(await at()).toMatchObject({ decision: { action: 'propose', questionResult: 'NO' } });
  });
  it('uses a price already recorded at close before asking again', async () => {
    m.observation = { provider: 'coingecko', symbol: 'BTC', price: 50_000, observedAt: CLOSE + 10 };
    points([CLOSE, 1]);
    expect(await at()).toMatchObject({ observation: { price: 50_000 } });
    expect(asked('coingecko.com')).toBe(0);
  });
  it('is not decided before close, without a price, or when the source fails, and says why', async () => {
    expect(await at(CLOSE - 1)).toMatchObject({ decision: { action: 'wait' } });
    expect(fetchMock).not.toHaveBeenCalled();
    points();
    expect(await at()).toMatchObject({ observation: null, decision: { action: 'manual-review', reason: expect.stringMatching(/no BTC price within 300 seconds/) } });
    fetchMock.mockRejectedValue(new Error('down'));
    expect(await at()).toMatchObject({ observation: null, decision: { action: 'manual-review', reason: expect.stringMatching(/could not be read/) } });
  });
  it('keeps the second-source rule when ENABLE_PRICE_CROSS_CHECK is on', async () => {
    vi.stubEnv('ENABLE_PRICE_CROSS_CHECK', 'true');
    points([CLOSE, 50_000]);
    expect(await at()).toMatchObject({ decision: { action: 'manual-review', reason: expect.stringMatching(/second price source/) } });
    m.crossCheck = { provider: 'pyth', symbol: 'BTC', price: 50_010, observedAt: CLOSE };
    points([CLOSE, 50_000]);
    expect(await at()).toMatchObject({ decision: { action: 'propose', questionResult: 'YES' } });
  });
  it('needs a second source to agree: Coinbase must be on the same side of the target and within 1%', async () => {
    points([CLOSE, 50_000]);
    coinbase([CLOSE, 50_100]);
    expect(await at()).toMatchObject({ decision: { action: 'propose', questionResult: 'YES' }, stated: 'YES', second: { price: 50_100, observedAt: CLOSE } });
    points([CLOSE, 45_010]);
    coinbase([CLOSE, 44_990]);
    expect(await at()).toMatchObject({ decision: { action: 'manual-review', reason: expect.stringMatching(/different sides/) }, stated: 'YES' });
    points([CLOSE, 50_000]);
    coinbase([CLOSE, 51_000]);
    expect(await at()).toMatchObject({ decision: { action: 'manual-review', reason: expect.stringMatching(/differ by 2\.00%/) }, stated: 'YES' });
  });
  it('is not decided while the second source cannot be read, and still says what CoinGecko alone gives', async () => {
    points([CLOSE, 50_000]);
    for (const broken of [() => new Response('{}', { status: 503 }), () => new Response('[]')]) {
      candles = broken;
      expect(await at()).toMatchObject({ decision: { action: 'manual-review', reason: expect.stringMatching(/Coinbase/) }, stated: 'YES', second: null });
    }
  });
  it('is null for a market that is not decided by a price, and undecided when the stored rule does not match the chain', async () => {
    for (const rows of [[], [{ analysis_json: null }], [{ analysis_json: { source: 'x-intent' } }], [{ analysis_json: { oracle: { provider: 'kalshi' } } }]]) {
      m.rows = rows;
      expect(await at()).toBeNull();
    }
    m.rows = [{ analysis_json: { oracle: { ...oracle, resolutionTimestamp: CLOSE + 60 } } }];
    expect(await at()).toMatchObject({ decision: { action: 'manual-review' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('records the price and the proposal like the settlement job did', async () => {
    const observation = { provider: 'coingecko' as const, symbol: 'BTC', price: 50_000, observedAt: CLOSE };
    await recordPriceProposal({ marketId: ID, closeTime: CLOSE, observation, result: 'YES', txHash: '0xhash' });
    expect(m.store).toHaveBeenCalledWith(ID, CLOSE, observation);
    expect(m.attempt).toHaveBeenCalledWith(expect.objectContaining({ marketId: ID, status: 'PROPOSED', questionResult: 'YES', txHash: '0xhash', observation }));
  });
});
