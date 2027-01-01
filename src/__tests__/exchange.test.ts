import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';
import { exchangeMessage, UNAVAILABLE } from '@/lib/exchange/messages';
import { statusOf, toListedMarket } from '@/lib/exchange/listed';
import { bestCents, cost, feeOf, LOT, mostItTakes, orderProblem, previewOrder, tokensFor, withoutOwn, yesPrice } from '@/lib/exchange/trade';
import { BadAnswer, orderDigest, orderHash, readMarket, readOrder, termsText, type ExchangeRules, type OrderView, type WalletView } from '@/lib/exchange/types';
import { atMostText, orderResult } from '@/lib/exchange/words';
import { MARKET, marketJson, orderJson } from './fixtures/exchange';

const examples = JSON.parse(readFileSync('test/exchange/examples.json', 'utf8'));
const T = 1_000_000n;
const YES_BUY = { buy: true, yes: true }; const NO_BUY = { buy: true, yes: false }; const YES_SELL = { buy: false, yes: true }; const NO_SELL = { buy: false, yes: false };
const book = { bids: [{ cents: 40, amount: 6n * T }, { cents: 35, amount: 2n * T }], asks: [{ cents: 45, amount: 3n * T }, { cents: 50, amount: 10n * T }] };
const rules: ExchangeRules = { chainId: 31337, exchange: '0x00000000000000000000000000000000000000e5', usdc: '0x3600000000000000000000000000000000000000', minBuy: T, maxBuysADay: 500n * T, orderLimit: 100n * T, maxOpenOrders: 20, launchFeeBps: 100, now: 1 };
const wallet: WalletView = { wallet: '0x0000000000000000000000000000000000000001', epoch: 0n, usdc: 100n * T, approved: 0n, needed: 0n, boughtToday: 0n, openOrders: 0, yes: 5n * T, no: 0n, yesOffered: 2n * T, noOffered: 0n, orders: [] };

describe('the shared examples', () => {
  it('gives every order the same hash and the same text to sign as the contract and the Rust code', () => {
    const domain = { chainId: examples.domain.chainId, exchange: examples.domain.verifyingContract };
    for (const c of examples.cases) {
      for (const o of c.orders) {
        const order = { wallet: examples.wallets[o.by], marketId: c.marketId, buy: o.buy, yes: o.yes, priceCents: o.priceCents, amount: BigInt(o.amount), maxFeeBps: o.maxFeeBps, expiry: BigInt(o.expiry), epoch: BigInt(o.epoch), salt: BigInt(o.salt) };
        expect(orderHash(order)).toBe(o.hash);
        expect(orderDigest(order, domain)).toBe(o.digest);
      }
      for (const f of c.steps.flatMap((s: { fills: { amount: number; priceCents: number; makerUsdc: number; takerUsdc: number; fee: number }[] }) => s.fills)) {
        expect(cost(BigInt(f.amount), f.priceCents)).toBe(BigInt(f.makerUsdc));
        expect(feeOf(BigInt(f.takerUsdc), c.feeBps)).toBe(BigInt(f.fee));
      }
    }
    expect(termsText(examples.terms)).toBe(examples.terms.text);
  });
});

describe('the answers of the server', () => {
  it('takes a market only when its words, times and id belong together', () => {
    expect(readMarket(marketJson())).toMatchObject({ id: MARKET, feeBps: 100, bond: 50n * T, volume: 0n });
    for (const change of [{ question: 'Another question?' }, { rule: 'YES always.' }, { closeTime: 1_800_090_001 }, { feeBps: 200 }, { bond: '1' }, { termsText: 'x' }, { sourceUrl: 'javascript:alert(1)' }]) {
      expect(() => readMarket({ ...marketJson(), ...change }), JSON.stringify(change)).toThrow(BadAnswer);
    }
    for (const change of [{ locked: 5 }, { locked: '1.5' }, { locked: '-1' }, { status: 'odd' }, { book: { bids: [{ cents: 0, amount: '1' }], asks: [] } }, { trading: 'yes' }]) {
      expect(() => readMarket({ ...marketJson(), ...change }), JSON.stringify(change)).toThrow(BadAnswer);
    }
    expect(readMarket({ ...marketJson(), volume: null }).volume).toBeNull();
  });
});

describe('prices', () => {
  it('come only from orders that wait', () => {
    expect([bestCents(book, YES_BUY), bestCents(book, NO_BUY), bestCents(book, YES_SELL), bestCents(book, NO_SELL)]).toEqual([45, 60, 40, 55]);
    expect(yesPrice(book)).toBe(0.425);
    expect(yesPrice({ bids: book.bids, asks: [] })).toBeNull();
    expect(bestCents({ bids: [], asks: [] }, YES_BUY)).toBeNull();
    const listed = toListedMarket(readMarket({ ...marketJson(), book: { bids: [{ cents: 40, amount: '10000' }], asks: [] } }));
    expect(listed).toMatchObject({ network: 'mainnet', status: 'OPEN', followPool: '0', exchange: { yesPrice: null, buyYesCents: null, buyNoCents: 60 } });
  });

  it('leave out the visitor’s own orders', () => {
    const mine = [readOrder({ ...orderJson(), yes: false, priceCents: 55, amount: '3000000' }), readOrder({ ...orderJson(), yes: true, priceCents: 40, amount: '2000000', filled: '1000000' })];
    expect(withoutOwn(book, mine)).toEqual({ bids: [{ cents: 40, amount: 5n * T }, book.bids[1]], asks: [book.asks[1]] });
  });

  it('tell a market that ended without a match from one that waits for a result', () => {
    const at = (over: object) => toListedMarket(readMarket({ ...marketJson(), trading: false, now: 1_800_090_000, ...over })).exchange;
    expect(at({ status: 'new' })).toMatchObject({ unused: true });
    expect(at({ status: 'open' })).toMatchObject({ unused: false });
    expect(at({ status: 'new', trading: true, now: 1_800_000_000 })).toMatchObject({ unused: false });
  });

  it('say the state of a market', () => {
    const at = { status: 'open' as const, outcome: null, now: 10, tradingEnds: 20, closeTime: 30 };
    expect([statusOf(at), statusOf({ ...at, now: 20 }), statusOf({ ...at, now: 30 }), statusOf({ ...at, status: 'settling' })]).toEqual(['OPEN', 'CLOSED', 'PENDING_RESOLUTION', 'PENDING_RESOLUTION']);
    expect([statusOf({ ...at, status: 'final', outcome: 'no' }), statusOf({ ...at, status: 'final', outcome: 'cancelled' })]).toEqual(['RESOLVED', 'VOIDED']);
  });
});

describe('an order', () => {
  it('never costs more than the amount, and 1 USDC is always enough for the smallest one', () => {
    for (let cents = 1; cents <= 99; cents++) {
      for (const usdc of [T, 5n * T, 12_345_678n, 100n * T]) {
        const tokens = tokensFor(usdc, cents, T);
        expect(tokens % LOT).toBe(0n);
        expect(cost(tokens, cents) >= T, `${usdc} at ${cents}`).toBe(true);
        // Only the smallest order may go up, by less than one step.
        expect(cost(tokens, cents) <= usdc || (usdc < T + cost(LOT, cents) && cost(tokens - LOT, cents) < T), `${usdc} at ${cents}`).toBe(true);
      }
    }
    expect(cost(tokensFor(T, 37, T), 37)).toBe(1_002_700n);
    expect(tokensFor(0n, 37, T)).toBe(0n);
  });

  it('says what can be matched now, at which price, and the most the fee can be', () => {
    expect(previewOrder(YES_BUY, 10n * T, 50, book, 100)).toEqual({ tokens: 10n * T, usdc: 5n * T, fee: 50_000n, now: 10n * T, nowUsdc: 1_350_000n + 3_500_000n });
    expect(previewOrder(YES_BUY, 10n * T, 45, book, 100)).toMatchObject({ now: 3n * T, nowUsdc: 1_350_000n });
    expect(previewOrder(YES_BUY, 10n * T, 44, book, 100)).toMatchObject({ now: 0n, nowUsdc: 0n });
    expect(previewOrder(NO_BUY, 7n * T, 65, book, 100)).toMatchObject({ now: 7n * T, nowUsdc: 3_600_000n + 650_000n });
    // A seller can get more than the price, so the fee can be on more.
    expect(previewOrder(YES_SELL, 6n * T, 30, book, 100)).toEqual({ tokens: 6n * T, usdc: 1_800_000n, fee: 24_000n, now: 6n * T, nowUsdc: 2_400_000n });
  });

  it('needs the same USDC as the server counts: price, fee, and one unit per step up to 20', () => {
    // The example of mainnet/server/tests/api.rs: 6 tokens at 40 cents.
    expect(mostItTakes(6n * T, 40, 100)).toBe(2_424_020n);
    expect(mostItTakes(LOT, 50, 100)).toBe(5_000n + 50n + 1n);
  });

  it('names each problem before the wallet opens', () => {
    const market = { trading: true, paused: false, feeBps: 100 };
    const say = (o: Partial<Parameters<typeof orderProblem>[0]>) => orderProblem({ side: YES_BUY, tokens: 10n * T, cents: 50, market, rules, wallet, ...o });
    expect(say({})).toBeNull();
    expect(say({ wallet: null })).toBeNull();
    expect(say({ cents: null })).toContain('1 to 99');
    expect(say({ tokens: T })).toContain('smallest buy is 1.00 USDC');
    expect(say({ tokens: 300n * T })).toContain('up to 100 USDC');
    expect(say({ wallet: { ...wallet, boughtToday: 497n * T } })).toContain('still buy for 3 USDC');
    expect(say({ wallet: { ...wallet, usdc: 5n * T } })).toMatch(/You have 5 USDC\. This order can take up to 5\.06 USDC/);
    expect(say({ wallet: { ...wallet, usdc: 6n * T, needed: 2n * T } })).toContain('your waiting orders need up to 2 USDC');
    expect(say({ wallet: { ...wallet, openOrders: 20 } })).toContain('20 waiting orders');
    expect(say({ side: YES_SELL, tokens: 4n * T })).toBe('You can sell 3 YES. The rest is already in a sale of yours that waits.');
    expect(say({ side: YES_SELL, tokens: 3n * T })).toBeNull();
    expect(say({ side: NO_SELL, tokens: T })).toContain('You can sell 0 NO');
    expect(say({ market: { ...market, trading: false } })).toContain('ended');
    expect(say({ market: { ...market, paused: true } })).toContain('paused');
  });
});

describe('what the visitor reads', () => {
  const order = (change: object): OrderView => readOrder({ ...orderJson(), ...change });
  const fill = { amount: '4000000', cents: 40, usdc: '1600000', fee: '16000', at: 1, tx: null };
  it('keeps matched, on its way and waiting apart', () => {
    expect(orderResult(order({}), 'USDC')).toMatchObject({ tone: 'waiting', title: 'Waiting for someone to take the other side' });
    for (const state of ['matched', 'sent']) expect(orderResult(order({ state }), 'USDC')).toMatchObject({ tone: 'busy', title: 'Matched, not confirmed yet' });
    expect(orderResult(order({ state: 'done', filled: '10000000', fills: [{ ...fill, amount: '10000000', usdc: '4000000', fee: '0' }] }), 'USDC')).toEqual({ tone: 'done', title: 'Matched', text: 'You bought 10.00 YES for 4.00 USDC, without a fee.' });
    const part = orderResult(order({ filled: '4000000', fills: [fill] }), 'USDC');
    expect([part.title, part.text]).toEqual(['Matched in part', 'You bought 4.00 YES for 1.60 USDC and paid 0.016 USDC as the fee. The other 6.00 YES wait for someone to take the other side.']);
    // The sum of fills the server does not know completely would be wrong.
    expect(orderResult(order({ filled: '5000000', fills: [fill] }), 'USDC').text).not.toContain('1.60');
    expect(orderResult(order({ state: 'closed', reason: 'not_enough_usdc' }), 'USDC').title).toContain('no longer had the USDC');
    expect(orderResult(order({ state: 'closed', reason: 'odd_code' }), 'USDC').title).toBe('Closed');
  });
  it('never shows a code, and rounds a cost up', () => {
    for (const code of ['wrong_market', 'constructor', 'x']) expect(exchangeMessage(code)).toContain('Nothing was placed');
    expect(exchangeMessage('store_unavailable')).toBe(UNAVAILABLE);
    expect(atMostText(1n, 'USDC')).toBe('0.01 USDC');
  });
});

describe('the route to the exchange', () => {
  const calls = vi.fn();
  beforeEach(() => {
    vi.resetModules(); calls.mockReset();
    vi.stubEnv('NODE_ENV', 'development'); vi.stubEnv('NEXT_PUBLIC_EXCHANGE_LOCAL', 'true'); vi.stubEnv('EXCHANGE_LOCAL_URL', 'http://127.0.0.1:8797');
    vi.stubGlobal('fetch', calls);
    calls.mockImplementation(async () => Response.json({ ok: true }));
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  const call = async (method: 'GET' | 'POST', path: string, body?: string, headers?: Record<string, string>) => {
    const route = await import('@/app/api/exchange/[...path]/route');
    const response = await route[method](new Request(`https://x.test/api/exchange/${path}`, { method, body, headers }), { params: Promise.resolve({ path: path.split('/') }) });
    return [response.status, await response.json()] as const;
  };
  const HASH = `0x${'ab'.repeat(32)}`; const WALLET = `0x${'1'.repeat(40)}`;

  it('passes on only the questions it knows', async () => {
    for (const path of ['rules', `markets/${HASH}`, `orders/${HASH}`, `wallets/${WALLET}/orders`, `wallets/${WALLET}/portfolio`, `wallets/${WALLET}/markets/${HASH}`]) {
      expect((await call('GET', path))[0], path).toBe(200);
      expect(calls.mock.lastCall![0]).toBe(`http://127.0.0.1:8797/v1/${path}`);
    }
    calls.mockClear();
    for (const path of ['', 'markets', '../secret', 'markets/..', `markets/${HASH}/x`, `markets/${HASH}?x`, 'orders', 'rules/', '//evil.example', 'wallets/me/portfolio', `wallets/${WALLET}/portfolio/x`]) expect((await call('GET', path))[0], path).toBe(404);
    for (const path of ['markets', 'rules', `orders/${HASH}`]) expect((await call('POST', path, '{}'))[0], path).toBe(404);
    expect(calls).not.toHaveBeenCalled();
  });

  it('gives back the code of a refusal, and its own when there is no answer', async () => {
    calls.mockResolvedValueOnce(Response.json({ error: 'too_small' }, { status: 422 }));
    expect(await call('POST', 'orders', '{"order":{"buy":true}}')).toEqual([422, { error: 'too_small' }]);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    calls.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:8797'));
    expect(await call('GET', 'rules')).toEqual([503, { error: 'exchange_unavailable' }]);
    calls.mockResolvedValueOnce(new Response('<html>'));
    expect((await call('GET', 'rules'))[0]).toBe(503);
    expect(JSON.stringify(quiet.mock.calls)).not.toContain('8797');
    quiet.mockRestore();
  });

  it('keeps bodies small and the owner’s country rule for buys', async () => {
    expect(await call('POST', 'orders', 'x'.repeat(24_001))).toEqual([413, { error: 'too_long' }]);
    expect((await call('POST', 'orders', '{'))[0]).toBe(400);
    vi.stubEnv('TRADE_BLOCKED_COUNTRIES_MAINNET', 'XA');
    expect(await call('POST', 'orders', '{"order":{"buy":true}}', { 'x-vercel-ip-country': 'XA' })).toEqual([403, { error: 'country_blocked' }]);
    expect((await call('POST', 'orders', '{"order":{}}', { 'x-vercel-ip-country': 'XA' }))[0]).toBe(403);
    expect(calls).not.toHaveBeenCalled();
    expect((await call('POST', 'orders', '{"order":{"buy":false}}', { 'x-vercel-ip-country': 'XA' }))[0]).toBe(200);
    expect((await call('POST', `orders/${HASH}/cancel`, '{}', { 'x-vercel-ip-country': 'XA' }))[0]).toBe(200);
  });

  it('shows a market list from the exchange, and fails instead of being empty', async () => {
    const { getPublicMarkets } = await import('@/lib/public-market-source');
    const { marketScope } = await import('@/lib/market-scope');
    calls.mockResolvedValueOnce(Response.json({ markets: [marketJson()] }));
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
    const scope = marketScope('mainnet');
    expect(scope).toMatchObject({ version: 'exchange', live: true, chainId: 31337 });
    expect(await getPublicMarkets(scope)).toMatchObject([{ marketId: MARKET as Hex, network: 'mainnet' }]);
    calls.mockRejectedValueOnce(new Error('down'));
    await expect(getPublicMarkets(scope)).rejects.toThrow();
    calls.mockResolvedValueOnce(Response.json({ markets: [{ ...marketJson(), question: 'Changed?' }] }));
    await expect(getPublicMarkets(scope)).rejects.toThrow();
    expect(() => scope.sql()).toThrow();
  });
});
