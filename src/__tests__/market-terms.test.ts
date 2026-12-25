import { describe, expect, it } from 'vitest';
import { stringToHex, type Hash } from 'viem';
import { commitmentHash, priceSpec, stableJson, termsFromChain } from '@/lib/market-terms';
import { parseCryptoOracleSpec } from '@/lib/oracle-policy';

const CLOSE = 1_800_000_000;
const SYMBOLS = ['BTC', 'ETH', 'SOL', 'XRP'];
const chain = (criteria: string, oracle: unknown, over: object = {}) => {
  const text = { marketId: '0x1', question: 'Q?', category: 'crypto', resolutionCriteria: criteria, resolutionTime: CLOSE };
  return {
    ancillaryData: stringToHex(stableJson(text)), closeTime: CLOSE,
    resolutionSourceHash: commitmentHash({ category: 'crypto', resolutionCriteria: criteria, oracle }), ...over,
  };
};

describe('terms rebuilt from the chain', () => {
  it.each([
    ['BTC', 47_500, 'YES if the CoinGecko USD price of BTC is at or above $47,500 at 3:00 PM UTC on December 30, 2026.'],
    ['XRP', 0.7735, 'YES if the CoinGecko USD price of XRP is at or above $0.7735 at 12:00 UTC.'],
    ['ETH', 1_500, 'At or above $1,500.'],
  ])('finds the price rule of a %s market at %d and proves it with the hash', (symbol, target, criteria) => {
    const terms = termsFromChain(chain(criteria, priceSpec(symbol, target, CLOSE)), SYMBOLS);
    expect(terms).toEqual({ kind: 'price', question: 'Q?', spec: priceSpec(symbol, target, CLOSE) });
    // The rule it builds is one the settlement code accepts.
    expect(() => parseCryptoOracleSpec(JSON.stringify({ oracle: priceSpec(symbol, target, CLOSE) }), CLOSE)).not.toThrow();
  });
  it('knows an event market by its missing price rule', () => {
    expect(termsFromChain(chain('YES if it is published.', null), SYMBOLS)).toEqual({ kind: 'event', question: 'Q?' });
  });
  it.each<[string, ReturnType<typeof chain>]>([
    ['the text was changed', { ...chain('At or above $1,500.', priceSpec('ETH', 1_500, CLOSE)), ancillaryData: chain('At or above $1,600.', null).ancillaryData }],
    ['the target is not in the text', chain('At or above the target.', priceSpec('ETH', 1_500, CLOSE))],
    ['the asset has no feed', chain('At or above $5.', priceSpec('SUI', 5, CLOSE))],
    ['the close time differs', chain('At or above $1,500.', priceSpec('ETH', 1_500, CLOSE), { closeTime: CLOSE + 1 })],
    ['the text is not JSON', { ...chain('x', null), ancillaryData: stringToHex('not json') }],
    ['the text is null', { ...chain('x', null), ancillaryData: stringToHex('null') }],
    ['the hash is empty', { ...chain('x', null), resolutionSourceHash: `0x${'0'.repeat(64)}` as Hash }],
  ])('gives no rule when %s', (_why, market) => {
    expect(termsFromChain(market, SYMBOLS)).toMatchObject({ kind: 'unknown', reason: expect.any(String) });
  });
});
