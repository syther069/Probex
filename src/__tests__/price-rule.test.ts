import { describe, expect, it } from 'vitest';
import {
  chainlinkVerdict, FIRST_ROUND_LIMIT_SECONDS, keeperDecision, ownerChoices, readingsAtClose, reviewBand, roundsAtClose, sideOf,
  chainlinkCheck, type FeedRound, type PriceReadings, type RoundReader,
} from '@/lib/price-rule';

const CLOSE = 1_800_000_000;
const TARGET = 1_000;
const round = (price: number, updatedAt: number, roundId = 1n): FeedRound => ({ roundId, price, updatedAt });
/** ETH: the band is 1%, so 990 and 1010 are the edges. */
const readings = (over: Partial<PriceReadings> = {}): PriceReadings => ({
  symbol: 'ETH', target: TARGET, closeTime: CLOSE, maxDelaySeconds: 300,
  coingecko: { price: 1_050, observedAt: CLOSE + 20 }, before: round(1_050, CLOSE - 600), after: round(1_055, CLOSE + 900), ...over,
});
const LATER = CLOSE + 3_600;

describe('the review band', () => {
  it('is wider than the feed moves between two updates, and unknown for an asset with no feed', () => {
    expect(reviewBand('BTC')).toBe(0.005);
    for (const s of ['ETH', 'SOL', 'XRP']) expect(reviewBand(s)).toBe(0.01);
    expect(reviewBand('SUI')).toBeNull();
  });
  it('counts the edges as clear and everything inside as too close', () => {
    expect(sideOf(1_010, TARGET, 0.01)).toBe('YES');
    expect(sideOf(990, TARGET, 0.01)).toBe('NO');
    for (const p of [1_009.99, 1_000, 990.01]) expect(sideOf(p, TARGET, 0.01)).toBe('CLOSE');
  });
});

describe('what the Chainlink feed says', () => {
  it('is clear only when the rounds before and after close are both clearly on one side', () => {
    expect(chainlinkVerdict(readings()).verdict).toBe('YES');
    expect(chainlinkVerdict(readings({ before: round(900, CLOSE - 1), after: round(890, CLOSE) })).verdict).toBe('NO');
  });
  it.each<[string, Partial<PriceReadings>]>([
    ['no round after close yet', { after: null }],
    ['no round before close', { before: null }],
    ['the rounds are on different sides', { before: round(900, CLOSE - 600) }],
    ['the round after close is inside the band', { after: round(1_005, CLOSE + 10) }],
    ['the round before close is inside the band', { before: round(1_005, CLOSE - 10) }],
    ['the feed had stopped before close', { before: round(1_050, CLOSE - 86_400 - 601) }],
    ['the first round came too late to say anything about close', { after: round(1_055, CLOSE + FIRST_ROUND_LIMIT_SECONDS + 1) }],
    ['an asset with no feed', { symbol: 'SUI' }],
    ['a round dated before close is not a round after close', { after: round(1_055, CLOSE - 1) }],
  ])('is unclear when %s', (_why, over) => {
    const v = chainlinkVerdict(readings(over));
    expect(v.verdict).toBe('UNCLEAR');
    expect(v.reason).not.toBe('');
  });
});

describe('what the two prices decide', () => {
  it('proposes only when CoinGecko and both Chainlink rounds agree outside the band', () => {
    expect(keeperDecision(readings(), LATER)).toMatchObject({ action: 'propose', result: 'YES' });
    const no = readings({ coingecko: { price: 900, observedAt: CLOSE }, before: round(905, CLOSE - 5), after: round(895, CLOSE + 5) });
    expect(keeperDecision(no, LATER)).toMatchObject({ action: 'propose', result: 'NO' });
  });
  it('waits before close, for the CoinGecko price, and for the first Chainlink round after close', () => {
    expect(keeperDecision(readings(), CLOSE - 1).action).toBe('wait');
    expect(keeperDecision(readings({ coingecko: null }), CLOSE + 299).action).toBe('wait');
    expect(keeperDecision(readings({ after: null }), CLOSE + FIRST_ROUND_LIMIT_SECONDS).action).toBe('wait');
  });
  it.each<[string, Partial<PriceReadings>, number]>([
    ['no CoinGecko price was recorded at close', { coingecko: null }, LATER],
    ['CoinGecko is inside the band', { coingecko: { price: 1_005, observedAt: CLOSE } }, LATER],
    ['CoinGecko is on the other side', { coingecko: { price: 900, observedAt: CLOSE } }, LATER],
    ['the CoinGecko price is from before close', { coingecko: { price: 1_050, observedAt: CLOSE - 1 } }, LATER],
    ['the CoinGecko price came too late', { coingecko: { price: 1_050, observedAt: CLOSE + 301 } }, LATER],
    ['Chainlink is unclear', { after: round(1_005, CLOSE + 10) }, LATER],
    ['no Chainlink round ever came', { after: null }, CLOSE + FIRST_ROUND_LIMIT_SECONDS + 1],
  ])('sends the market to the owner when %s', (_why, over, now) => {
    expect(keeperDecision(readings(over), now).action).toBe('review');
  });
});

describe('what the owner may propose', () => {
  const allowed = (over: Partial<PriceReadings>, now = LATER) => ownerChoices(readings(over), now).allowed;
  it('is only the clear result when both sources agree', () => expect(allowed({})).toEqual(['YES']));
  it('is only a cancel when the two sources clearly disagree', () => {
    expect(allowed({ coingecko: { price: 900, observedAt: CLOSE } })).toEqual(['VOID']);
  });
  it('is the clear Chainlink result or a cancel when CoinGecko is missing', () => expect(allowed({ coingecko: null })).toEqual(['YES', 'VOID']));
  it('follows the CoinGecko price when Chainlink is too close to call', () => {
    const near = { before: round(1_003, CLOSE - 5), after: round(998, CLOSE + 5) };
    expect(allowed({ ...near, coingecko: { price: 1_000, observedAt: CLOSE } })).toEqual(['YES', 'VOID']);
    expect(allowed({ ...near, coingecko: { price: 999.99, observedAt: CLOSE } })).toEqual(['NO', 'VOID']);
    expect(allowed({ ...near, coingecko: null })).toEqual(['YES', 'NO', 'VOID']);
  });
  it('is nothing before close, and nothing while the first Chainlink round after close can still come', () => {
    expect(allowed({}, CLOSE - 1)).toEqual([]);
    expect(allowed({ after: null }, CLOSE + FIRST_ROUND_LIMIT_SECONDS)).toEqual([]);
    expect(allowed({ after: null }, CLOSE + FIRST_ROUND_LIMIT_SECONDS + 1)).toEqual(['YES', 'VOID']);
  });
});

describe('the second look at a proposal', () => {
  it('disputes only a result that both Chainlink rounds clearly contradict', () => {
    expect(chainlinkCheck(readings(), 'NO').action).toBe('dispute');
    expect(chainlinkCheck(readings(), 'YES').action).toBe('ok');
    expect(chainlinkCheck(readings({ after: null }), 'NO').action).toBe('alert');
    expect(chainlinkCheck(readings({ before: round(1_005, CLOSE - 1) }), 'NO').action).toBe('alert');
  });
  it('never disputes a cancel; it only tells the owner', () => expect(chainlinkCheck(readings(), 'VOID').action).toBe('alert'));
});

describe('the three can never contradict each other', () => {
  const prices = [900, 989, 991, 999, 1_000, 1_009, 1_011, 1_100];
  const rounds = (at: number) => [null, ...prices.map((p) => round(p, at))];
  const gecko = [null, ...prices.map((price) => ({ price, observedAt: CLOSE + 1 }))];
  it('the second look never rejects what the prices decide or what the owner may propose, now or after more rounds arrive', () => {
    let checked = 0;
    for (const coingecko of gecko) for (const before of rounds(CLOSE - 60)) for (const after of rounds(CLOSE + 60)) {
      for (const now of [LATER, CLOSE + FIRST_ROUND_LIMIT_SECONDS + 1]) {
        const r = readings({ coingecko, before, after });
        const auto = keeperDecision(r, now);
        const { allowed } = ownerChoices(r, now);
        if (auto.action === 'propose') expect(allowed).toEqual([auto.result]);
        for (const choice of allowed) {
          expect(chainlinkCheck(r, choice).action).not.toBe('dispute');
          // The feed came back after the time limit: too late to say anything about the price at close.
          if (!after) for (const p of prices) expect(chainlinkCheck({ ...r, after: round(p, CLOSE + FIRST_ROUND_LIMIT_SECONDS + 1) }, choice).action).not.toBe('dispute');
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(500);
  });
});

/** A feed whose rounds are [price, updatedAt], first round = 1, in one phase. */
function feed(rounds: [number, number][], phase = 1n, missing: number[] = []): RoundReader & { reads: number } {
  const id = (n: number) => (phase << 64n) | BigInt(n);
  const self = {
    reads: 0,
    async latest() { self.reads++; return { roundId: id(rounds.length), price: rounds[rounds.length - 1][0], updatedAt: rounds[rounds.length - 1][1] }; },
    async round(roundId: bigint) {
      self.reads++;
      const n = Number(roundId & 0xffffffffffffffffn);
      if (n < 1 || n > rounds.length || missing.includes(n)) throw new Error('No data present');
      return { roundId, price: rounds[n - 1][0], updatedAt: rounds[n - 1][1] };
    },
  };
  return self;
}

describe('finding the rounds around close', () => {
  const history = Array.from({ length: 5_000 }, (_, i): [number, number] => [1_000 + i, CLOSE - 400_000 + i * 100]);
  it('finds the last round before and the first round at or after close, however late it looks', async () => {
    const f = feed(history);
    const r = await roundsAtClose(f, CLOSE);
    expect(r.after).toMatchObject({ updatedAt: CLOSE });
    expect(r.before).toMatchObject({ updatedAt: CLOSE - 100 });
    expect(f.reads).toBeLessThan(20);
  });
  it('has no round after close while the feed has not updated', async () => {
    const r = await roundsAtClose(feed([[1, CLOSE - 200], [2, CLOSE - 100]]), CLOSE);
    expect(r).toMatchObject({ before: { price: 2 }, after: null });
  });
  it('has no round before close when the feed moved to a new contract since', async () => {
    expect(await roundsAtClose(feed([[5, CLOSE + 10], [6, CLOSE + 20]], 3n), CLOSE)).toMatchObject({ before: null, after: { price: 5 } });
  });
  it('does not guess when a round cannot be read, or the rounds are out of order', async () => {
    await expect(roundsAtClose(feed([[1, CLOSE - 10], [2, CLOSE + 10]], 1n, [1]), CLOSE)).rejects.toThrow();
    const bad: RoundReader = { latest: async () => round(1, CLOSE + 5, 3n), round: async (id) => round(1, id === 2n ? CLOSE + 9 : CLOSE - 9, id) };
    const got = await roundsAtClose(bad, CLOSE);
    expect(got.before!.updatedAt).toBeLessThan(CLOSE);
    expect(got.after!.updatedAt).toBeGreaterThanOrEqual(CLOSE);
    expect(got.after!.roundId - got.before!.roundId).toBe(1n);
  });
  it('refuses a price or a time that makes no sense', async () => {
    await expect(roundsAtClose({ latest: async () => round(0, CLOSE + 5), round: async () => round(0, CLOSE - 5) }, CLOSE)).rejects.toThrow('not usable');
    await expect(roundsAtClose({ latest: async () => round(5, 0), round: async () => round(5, 0) }, CLOSE)).rejects.toThrow('not usable');
  });
});

it('puts the terms, the stored price and the rounds together', () => {
  const spec = { symbol: 'ETH', targetPrice: TARGET, resolutionTimestamp: CLOSE, maxObservationDelaySeconds: 300 };
  const r = readingsAtClose(spec, { price: 1_050, observedAt: CLOSE + 1 }, { before: null, after: null });
  expect(r).toEqual({ symbol: 'ETH', target: TARGET, closeTime: CLOSE, maxDelaySeconds: 300, coingecko: { price: 1_050, observedAt: CLOSE + 1 }, before: null, after: null });
});
