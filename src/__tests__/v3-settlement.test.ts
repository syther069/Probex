import { describe, expect, it } from 'vitest';
import { stringToHex, type Address, type Hash } from 'viem';
import { commitmentHash, priceSpec, stableJson } from '@/lib/market-terms';
import { ARBITRATION_SECONDS, type V3Market } from '@/lib/v3-chain';
import { checkProposal, disputeEndsAt, marketTerms, priceAdvice, proposeBy, readPrices, v3Stage } from '@/lib/v3-settlement';

const CLOSE = 1_800_000_000;
const HOUR = 3_600;
const FEED = '0x00000000000000000000000000000000000000fe' as Address;
const FEEDS = { BTC: FEED };
const YES = 10n ** 18n;
const VOID = 5n * 10n ** 17n;

const terms = (oracle: unknown) => {
  const [category, resolutionCriteria] = ['Crypto', 'YES if BTC is at or above $100,000 at close.'];
  return {
    ancillaryData: stringToHex(stableJson({ question: 'Will BTC be at $100,000?', category, resolutionCriteria })),
    resolutionSourceHash: commitmentHash({ category, resolutionCriteria, oracle }),
  };
};
const PRICE_TERMS = terms(priceSpec('BTC', 100_000, CLOSE));
const request = (state: number, over: Partial<NonNullable<V3Market['request']>> = {}) =>
  ({ state, bond: 50_000_000n, liveness: 2 * HOUR, requestedAt: CLOSE + 60, proposedAt: 0, proposedPrice: 0n, ...over });
const market = (over: Partial<V3Market> = {}): V3Market => ({
  address: '0x00000000000000000000000000000000000000a1', marketId: `0x${'1'.repeat(64)}`, marketState: 1, oracleState: 0, closeTime: CLOSE, closedEarlyAt: 0,
  voidAfter: CLOSE + 100 * HOUR, liveness: 2 * HOUR, oracle: '0x00000000000000000000000000000000000000b1', requestKey: `0x${'2'.repeat(64)}` as Hash,
  ...PRICE_TERMS, request: null, ...over,
});
/** A feed with one round per entry, oldest first. */
const feed = (rounds: [price: number, updatedAt: number][]) => {
  const read = (i: number) => [(1n << 64n) + BigInt(i + 1), BigInt(Math.round(rounds[i][0] * 1e8)), 0n, BigInt(rounds[i][1]), 0n];
  return {
    readContract: async ({ functionName, args }: { functionName: string; args?: [bigint] }) =>
      (functionName === 'latestRoundData' ? read(rounds.length - 1) : read(Number(args![0] - (1n << 64n)) - 1)),
  } as never;
};
const ABOVE = feed([[101_900, CLOSE - 900], [102_000, CLOSE - 300], [102_100, CLOSE + 200], [90_000, CLOSE + 900]]);

describe('what a V3 market needs next', () => {
  const now = CLOSE + HOUR;
  const proposed = request(2, { proposedAt: now, proposedPrice: YES });
  it.each([
    ['still open', market({ marketState: 0 }), now, 'open'],
    ['closed', market(), now, 'request'],
    ['requested', market({ oracleState: 1, request: request(1) }), now, 'propose'],
    ['in the dispute window', market({ oracleState: 2, request: proposed }), now + 2 * HOUR - 1, 'dispute-window'],
    ['after the dispute window', market({ oracleState: 2, request: proposed }), now + 2 * HOUR, 'finalize'],
    ['proposed and past the cancel time: it can only be finalized', market({ oracleState: 2, request: proposed }), CLOSE + 101 * HOUR, 'finalize'],
    ['disputed', market({ oracleState: 3, request: request(3) }), now, 'disputed'],
    ['disputed and never decided', market({ oracleState: 3, request: request(3) }), CLOSE + 100 * HOUR, 'void'],
    ['nobody proposed in time', market({ oracleState: 1, request: request(1) }), CLOSE + 50 * HOUR + 1, 'too-late'],
    ['never requested', market(), CLOSE + 100 * HOUR, 'void'],
    ['cancelled with a dispute still open', market({ marketState: 3, oracleState: 3, request: request(3) }), CLOSE + 101 * HOUR, 'release-dispute'],
    ['cancelled', market({ marketState: 3 }), CLOSE + 101 * HOUR, 'done'],
    ['resolved', market({ marketState: 2, oracleState: 4, request: request(4) }), now, 'done'],
  ] as const)('%s', (_name, m, at, stage) => expect(v3Stage(m, at)).toBe(stage));

  it('leaves 48 hours after close to propose, with the timing new price markets get', () => {
    expect(proposeBy(market())).toBe(CLOSE + 100 * HOUR - 2 * HOUR - ARBITRATION_SECONDS);
    expect(proposeBy(market())).toBeGreaterThanOrEqual(CLOSE + 48 * HOUR);
    expect(disputeEndsAt(market({ request: proposed }))).toBe(now + 2 * HOUR);
    expect(disputeEndsAt(market({ request: request(1) }))).toBeNull();
  });
});

describe('the two prices at close', () => {
  it('reads the rounds on both sides of close, not the latest one', async () => {
    const t = marketTerms(market(), FEEDS);
    if (t.kind !== 'price') throw new Error('not a price market');
    const readings = await readPrices(ABOVE, FEEDS, t.spec, { price: 102_050, observedAt: CLOSE + 60 });
    expect([readings.before?.price, readings.after?.price]).toEqual([102_000, 102_100]);
    expect(priceAdvice(readings, CLOSE + HOUR)).toMatchObject({ decision: { action: 'propose', result: 'YES' }, allowed: ['YES'] });
  });
  it('leaves only a cancel when CoinGecko and Chainlink clearly disagree', async () => {
    const t = marketTerms(market(), FEEDS);
    if (t.kind !== 'price') throw new Error('not a price market');
    const advice = priceAdvice(await readPrices(ABOVE, FEEDS, t.spec, { price: 95_000, observedAt: CLOSE + 60 }), CLOSE + HOUR);
    expect(advice).toMatchObject({ decision: { action: 'review' }, allowed: ['VOID'] });
  });
});

describe('the second look at a proposed result', () => {
  const at = (price: bigint, over: Partial<V3Market> = {}) => market({ oracleState: 2, request: request(2, { proposedAt: CLOSE + HOUR, proposedPrice: price }), ...over });
  it('says ok when Chainlink agrees and wrong when it clearly does not', async () => {
    expect(await checkProposal(ABOVE, FEEDS, at(YES))).toMatchObject({ verdict: 'ok' });
    expect(await checkProposal(ABOVE, FEEDS, at(0n))).toMatchObject({ verdict: 'wrong', text: expect.stringContaining('NO was proposed but') });
  });
  it('asks for a person when it cannot tell', async () => {
    expect(await checkProposal(ABOVE, FEEDS, at(VOID))).toMatchObject({ verdict: 'check' });
    expect(await checkProposal(feed([[100_100, CLOSE - 60], [100_050, CLOSE + 60]]), FEEDS, at(YES))).toMatchObject({ verdict: 'check' });
    expect(await checkProposal(ABOVE, FEEDS, at(YES, terms(null)))).toMatchObject({ verdict: 'check', text: expect.stringContaining('source') });
    expect(await checkProposal(ABOVE, FEEDS, at(YES, { resolutionSourceHash: `0x${'9'.repeat(64)}` }))).toMatchObject({ verdict: 'check', text: expect.stringContaining('hash') });
    expect(await checkProposal({ readContract: async () => { throw new Error('down'); } } as never, FEEDS, at(YES))).toMatchObject({ verdict: 'check', text: expect.stringContaining('Reload') });
  });
});
