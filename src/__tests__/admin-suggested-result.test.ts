import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ priceResult: vi.fn(), readOfficial: vi.fn() }));
vi.mock('@/lib/admin/price-result', () => ({ priceResult: m.priceResult }));
vi.mock('@/lib/admin/official-result', () => ({ readOfficialResult: m.readOfficial }));

import type { SettlementRow } from '@/lib/admin/settlement-queue';
import { forgetSuggestions, suggestResult } from '@/lib/admin/suggested-result';

const NOW = 1_800_000_000;
const market = (over: Partial<SettlementRow> = {}): SettlementRow => ({
  marketId: '0x1', marketAddress: '0xa', question: 'Will it?', state: 'CLOSED', oracleState: 'NONE', closeTime: NOW - 600, voidAfter: NOW + 90_000, liveness: 7_200,
  intentId: 'i', kind: 'price', sourceName: 'CoinGecko', sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin', rule: 'YES if ...', priceMarket: true, disputeEndsAt: null, proposed: null, ...over,
});
const event = (over: Partial<SettlementRow> = {}) => market({ kind: 'event', priceMarket: false, sourceName: 'The Agency', sourceUrl: 'https://agency.gov/', ...over });
const price = (over: object = {}) => ({
  symbol: 'BTC', targetPrice: 45_000, sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin', observation: { provider: 'coingecko', symbol: 'BTC', price: 47_005.33, observedAt: NOW - 598 },
  second: { price: 47_002.85, observedAt: NOW - 600, sourceUrl: 'https://exchange.coinbase.com/trade/BTC-USD' }, stated: 'YES', decision: { action: 'propose', questionResult: 'YES', price: 1n, reason: 'above' }, ...over,
});

beforeEach(() => {
  forgetSuggestions();
  m.priceResult.mockReset().mockResolvedValue(price());
  m.readOfficial.mockReset().mockResolvedValue(null);
});

describe('the suggested result of a price market', () => {
  it('gives the result, both prices with their links and when it was read', async () => {
    const s = await suggestResult(market(), NOW);
    expect(s).toMatchObject({ answer: 'YES', via: 'price', readAt: new Date(NOW * 1000).toISOString() });
    expect(s.lines).toEqual([
      { label: 'Target', text: 'BTC at or above $45,000', url: null },
      { label: 'CoinGecko at close', text: expect.stringMatching(/^\$47,005\.33 at /), url: 'https://www.coingecko.com/en/coins/bitcoin' },
      { label: 'Coinbase at close', text: expect.stringMatching(/^\$47,002\.85 at /), url: 'https://exchange.coinbase.com/trade/BTC-USD' },
    ]);
    expect(m.priceResult).toHaveBeenCalledWith('0x1', NOW - 600, NOW);
  });
  it('has no answer when the decision is open, whatever one source says, and gives the reason', async () => {
    m.priceResult.mockResolvedValue(price({ second: null, decision: { action: 'manual-review', reason: 'Coinbase has no price' } }));
    const s = await suggestResult(market(), NOW);
    expect(s).toMatchObject({ answer: null, via: null, reason: expect.stringMatching(/Coinbase has no price/) });
    expect(s.lines.map((l) => l.text).join()).toContain('not read');
  });
  it('has no answer when the database or the source fails', async () => {
    m.priceResult.mockRejectedValue(new Error('down'));
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect(await suggestResult(market(), NOW)).toMatchObject({ answer: null, via: null, reason: expect.stringMatching(/could not be read/) });
  });
});

describe('the suggested result of an event', () => {
  it('asks the owner to read the source when it cannot be read by a fixed rule', async () => {
    expect(await suggestResult(event(), NOW)).toMatchObject({ answer: null, via: null, reason: 'Read the source and choose.' });
    expect(m.priceResult).not.toHaveBeenCalled();
  });
  it('shows what the official source says, with the page it was read from', async () => {
    m.readOfficial.mockResolvedValue({ answer: 'NO', value: '3.75 to 4 percent', sourceUrl: 'https://www.federalreserve.gov/x.htm', reason: 'The statement names another range' });
    expect(await suggestResult(event(), NOW)).toMatchObject({
      answer: 'NO', via: 'source', reason: 'The statement names another range', lines: [{ label: 'Official source', text: '3.75 to 4 percent', url: 'https://www.federalreserve.gov/x.htm' }],
    });
  });
  it('keeps a reading without an answer as "cannot tell"', async () => {
    m.readOfficial.mockResolvedValue({ answer: null, value: null, sourceUrl: 'https://www.federalreserve.gov/x.htm', reason: 'The minutes are not published yet' });
    expect(await suggestResult(event(), NOW)).toMatchObject({ answer: null, via: null, reason: 'The minutes are not published yet' });
  });
});

describe('asking the sources only once', () => {
  it('keeps an answer for 10 minutes and "cannot tell" for one, and two readers share one request', async () => {
    await Promise.all([suggestResult(market(), NOW), suggestResult(market(), NOW)]);
    await suggestResult(market(), NOW + 599);
    expect(m.priceResult).toHaveBeenCalledTimes(1);
    await suggestResult(market(), NOW + 600);
    expect(m.priceResult).toHaveBeenCalledTimes(2);
    m.priceResult.mockResolvedValue(price({ decision: { action: 'manual-review', reason: 'x' } }));
    await suggestResult(market({ marketId: '0x2' }), NOW);
    await suggestResult(market({ marketId: '0x2' }), NOW + 59);
    expect(m.priceResult).toHaveBeenCalledTimes(3);
    await suggestResult(market({ marketId: '0x2' }), NOW + 60);
    expect(m.priceResult).toHaveBeenCalledTimes(4);
  });
});
