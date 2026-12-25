import { describe, expect, it } from 'vitest';
import {
  buildAnalytics, formatSpan, recordNote, type AnalyticsEvent, type AnalyticsInput, type AnalyticsMarket,
} from '@/lib/analytics';

/** 25 December 2026, 14:00 UTC. */
const NOW = 1_798_207_200;
const DAY = 86_400;

const FOMC = '0x848Fb491e725653B7096C42B2e386B045bB624ff';
const FOMC_AMM = '0x4D45135E8aa3e6979688a4a1F780BEfdd2602FaD';
const PCE = '0xF3C73eD3714F2Fdc704Eab80aaeB5Ae0C57b527b';
const PCE_AMM = '0x31207082000000000000000000000000000000aA';
const YES = '0x00000000000000000000000000000000000000E1';
const NO = '0x00000000000000000000000000000000000000E2';

const intent = (over: Record<string, unknown> = {}) => ({
  source: 'x-intent',
  xIntent: { kind: 'event', rule: 'YES if the statement says so.', sourceName: 'Federal Reserve', sourceUrl: 'https://www.federalreserve.gov/', xLean: null, xLeanState: 'unknown', ...over },
});

function market(over: Partial<AnalyticsMarket> = {}): AnalyticsMarket {
  return {
    marketId: '0xm1', marketAddress: FOMC, ammAddress: FOMC_AMM, yesTokenAddress: YES, requestKey: '0xkey1',
    state: 'OPEN', outcome: null, closeTime: NOW + 5 * DAY, tradingCutoff: 3600, closedEarlyAt: null, disputeSeconds: 86_400,
    question: 'Will the Fed raise rates?', category: 'ECONOMICS', analysis: intent(), ...over,
  };
}

let serial = 0;
function event(name: string, contract: string, payload: Record<string, unknown>, block = 100): AnalyticsEvent {
  serial += 1;
  return { name, contract: contract.toLowerCase(), block, tx: `0xtx${serial}`, payload };
}
const seed = (amm: string, block = 1) => event('LiquidityAdded', amm, { yesAmount: '5000000', noAmount: '5000000' }, block);

function input(over: Partial<AnalyticsInput> = {}): AnalyticsInput {
  return {
    indexed: { block: 79_192_765, at: '2026-12-25T13:33:05.081Z' },
    markets: [market()], events: [], checks: [], forecasts: [], observed: [], tradeDays: {}, olderPools: null, ...over,
  };
}
const build = (over: Partial<AnalyticsInput> = {}, now = NOW) => buildAnalytics(input(over), now);

describe('market counts', () => {
  it('puts every market in exactly one state, by the clock and not only by the stored state', () => {
    const { markets } = build({ markets: [
      market({ marketId: '0x1' }),
      // Still OPEN in the index, but trading has stopped: the index moves only with "Update site".
      market({ marketId: '0x2', closeTime: NOW + 3600 }),
      market({ marketId: '0x3', state: 'CLOSED', closeTime: NOW - DAY }),
      market({ marketId: '0x4', state: 'RESOLVED', outcome: 'YES', closeTime: NOW - DAY }),
      market({ marketId: '0x5', state: 'RESOLVED', outcome: 'UNDETERMINED', closeTime: NOW - DAY }),
      market({ marketId: '0x6', state: 'VOIDED', closeTime: NOW - DAY }),
      market({ marketId: '0x7', closeTime: NOW + 5 * DAY, closedEarlyAt: NOW - 60 }),
    ] });
    expect(markets).toMatchObject({ total: 7, open: 1, waiting: 3, resolved: 1, cancelled: 2 });
  });

  it('leaves out a market without a real question, as the Markets page does', () => {
    const { markets } = build({ markets: [market({ marketId: '0x1' }), market({ marketId: '0x2', question: null }), market({ marketId: '0x3', question: 'Probex V2 market 0xabc...' })] });
    expect(markets.total).toBe(1);
  });

  it('tells ideas from X apart from Probex picks', () => {
    const { markets } = build({ markets: [market({ marketId: '0x1' }), market({ marketId: '0x2', analysis: intent({ origin: 'x' }) }), market({ marketId: '0x3', analysis: intent({ origin: 'calendar' }) }), market({ marketId: '0x4', analysis: null })] });
    expect(markets).toMatchObject({ fromX: 2, picks: 1 });
  });
});

describe('traded USDC', () => {
  const buy = (contractMarket: string, payer: string, usdcIn: string, block = 100) => event('Bought', '0xrouter', { market: contractMarket, payer, recipient: '0xother', yes: true, usdcIn }, block);
  const sell = (contractMarket: string, seller: string, usdcOut: string, block = 100) => event('Sold', '0xrouter', { market: contractMarket, seller, recipient: '0xother', yes: true, usdcOut }, block);

  it('counts router buys and sells once, never the pool swap or the starting liquidity', () => {
    const a = build({ events: [
      event('MarketCreatedV2_1', '0xfactory', { market: FOMC, initialLiquidity: '5000000' }), seed(FOMC_AMM),
      event('Swap', FOMC_AMM, { tokenIn: NO, amountIn: '9950248', amountOut: '3316582', protocolFee: '0' }),
      buy(FOMC, '0xAAA', '10000000'), sell(FOMC.toLowerCase(), '0xaaa', '2500000'), buy(FOMC, '0xBBB', '1000000'),
    ] });
    expect(a.trading).toMatchObject({ usdc: 13.5, trades: 3, wallets: 2, marketsTraded: 1 });
    expect(a.trading?.byMarket).toEqual([{ marketId: '0xm1', question: 'Will the Fed raise rates?', usdc: 13.5, trades: 3, wallets: 2 }]);
    expect(a.startingLiquidity).toEqual({ usdc: 5, markets: 1 });
  });

  it('ignores trades of markets that are not counted', () => {
    expect(build({ events: [buy('0xSomeOldMarket', '0xAAA', '10000000')] }).trading).toMatchObject({ usdc: 0, trades: 0, wallets: 0 });
  });

  it('is unknown, not zero, when the index was never read', () => {
    const a = build({ indexed: null });
    expect(a.trading).toBeNull();
    expect(a.startingLiquidity).toBeNull();
  });

  it('groups trades by the UTC day of their block and fills the quiet days between with real zeros', () => {
    const a = build({
      events: [buy(FOMC, '0xA', '10000000', 10), buy(FOMC, '0xB', '15000000', 20), sell(FOMC, '0xB', '5000000', 21)],
      tradeDays: { 10: '2026-12-22', 20: '2026-12-24', 21: '2026-12-24' },
    });
    expect(a.trading?.byDay).toEqual([
      { day: '2026-12-22', usdc: 10, trades: 1 }, { day: '2026-12-23', usdc: 0, trades: 0 },
      { day: '2026-12-24', usdc: 20, trades: 2 }, { day: '2026-12-25', usdc: 0, trades: 0 },
    ]);
  });

  it('shows the last 30 days at most', () => {
    const a = build({ events: [buy(FOMC, '0xA', '1000000', 10), buy(FOMC, '0xA', '2000000', 20)], tradeDays: { 10: '2026-09-01', 20: '2026-12-24' } });
    expect(a.trading?.byDay).toHaveLength(30);
    expect(a.trading?.byDay?.[0].day).toBe('2026-11-26');
    expect(a.trading?.usdc).toBe(3);
  });

  it('has no days when a block time could not be read, but keeps the totals', () => {
    const events = [buy(FOMC, '0xA', '10000000', 10), buy(FOMC, '0xA', '10000000', 20)];
    expect(build({ events, tradeDays: null }).trading).toMatchObject({ usdc: 20, byDay: null });
    expect(build({ events, tradeDays: { 10: '2026-12-22' } }).trading).toMatchObject({ usdc: 20, byDay: null });
  });
});

describe('money held against money owed', () => {
  const second = market({ marketId: '0xm2', marketAddress: PCE });
  it('adds the checks of the counted markets and says how many were checked', () => {
    const a = build({ markets: [market(), second], checks: [
      { marketAddress: FOMC.toLowerCase(), held: '14950248', owed: '14950248', solvent: true, block: 5 },
      { marketAddress: '0xSomeOldMarket', held: '99000000', owed: '1', solvent: true, block: 9 },
    ] });
    expect(a.money).toEqual({ heldUsdc: 14.950248, owedUsdc: 14.950248, checked: 1, total: 2, short: 0 });
  });
  it('counts a market that holds less than it owes', () => {
    expect(build({ checks: [{ marketAddress: FOMC, held: '1', owed: '2', solvent: false, block: 5 }] }).money).toMatchObject({ short: 1 });
  });
  it('is unknown when nothing was checked or the checks could not be read', () => {
    expect(build({ checks: [] }).money).toBeNull();
    expect(build({ checks: null }).money).toBeNull();
  });
});

describe('who was right', () => {
  const close = NOW - 2 * DAY;
  const stop = close - 3600;
  const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
  const forecast = (agentId: string, probability: number, at: number, marketId = '0xm1') => ({ marketId, agentId, probability, confidence: 0.6, modelProvider: 'xai', at: iso(at) });
  const resolved = (over: Partial<AnalyticsMarket> = {}) => market({ state: 'RESOLVED', outcome: 'YES', closeTime: close, ...over });

  it("reads the market's own price after its last trade (the real December FOMC pool)", () => {
    const a = build({ markets: [resolved()], events: [seed(FOMC_AMM), event('Swap', FOMC_AMM, { tokenIn: NO, amountIn: '9950248', amountOut: '3316582', protocolFee: '0' })] });
    const reading = a.results[0].market;
    expect(reading?.yes).toBeCloseTo(14950248 / (14950248 + 1683418), 5);
    expect(reading).toMatchObject({ right: true, trades: 1 });
  });

  it('follows swaps both ways and matches the reserves the November PCE pool holds on Arc', () => {
    const a = build({ markets: [resolved({ marketAddress: PCE, ammAddress: PCE_AMM })], events: [
      seed(PCE_AMM),
      event('Swap', PCE_AMM, { tokenIn: NO, amountIn: '9950248', amountOut: '3316582', protocolFee: '0' }, 10),
      event('Swap', PCE_AMM, { tokenIn: YES, amountIn: '14925373', amountOut: '13421194', protocolFee: '0' }, 20),
      event('Swap', PCE_AMM, { tokenIn: NO, amountIn: '14925373', amountOut: '15051264', protocolFee: '0' }, 30),
    ] });
    // reserves() on 2026-12-25: 1557527 YES, 16454427 NO.
    expect(a.results[0].market?.yes).toBeCloseTo(16454427 / (16454427 + 1557527), 5);
    expect(a.results[0].market?.trades).toBe(3);
  });

  it('gives no market reading when nobody traded, because 50% is only the starting price', () => {
    expect(build({ markets: [resolved()], events: [seed(FOMC_AMM)] }).results[0].market).toBeNull();
  });

  it('takes the protocol fee out of the pool', () => {
    const a = build({ markets: [resolved()], events: [seed(FOMC_AMM), event('Swap', FOMC_AMM, { tokenIn: NO, amountIn: '1000000', amountOut: '800000', protocolFee: '100000' })] });
    expect(a.results[0].market?.yes).toBeCloseTo(5_900_000 / (5_900_000 + 4_200_000), 5);
  });

  it("uses each agent's last forecast before trading stopped, and the median of the agents", () => {
    const a = build({ markets: [resolved()], forecasts: [
      forecast('a', 0.2, stop - 500), forecast('a', 0.7, stop - 100), forecast('a', 0.01, stop + 1),
      forecast('b', 0.6, stop - 100), forecast('c', 0.01, stop + 10),
    ] });
    expect(a.results[0].ai).toEqual({ yes: 0.65, right: true, agents: 2 });
  });

  it('gives no AI reading for one agent alone, or when all forecasts came too late', () => {
    expect(build({ markets: [resolved()], forecasts: [forecast('a', 0.7, stop - 100)] }).results[0].ai).toBeNull();
    expect(build({ markets: [resolved()], forecasts: [forecast('a', 0.7, stop), forecast('b', 0.7, stop + 5)] }).results[0].ai).toBeNull();
  });

  it("uses the reading of X saved at publication, and none when there was no reading", () => {
    expect(build({ markets: [resolved({ analysis: intent({ xLean: 0.9, xLeanState: undefined }) })] }).results[0].x).toEqual({ yes: 0.9, right: true });
    expect(build({ markets: [resolved({ analysis: intent({ xLean: 0.38, xLeanState: 'available' }) })] }).results[0].x).toEqual({ yes: 0.38, right: false });
    expect(build({ markets: [resolved({ analysis: intent({ xLean: 0.8, xLeanState: 'insufficient' }) })] }).results[0].x).toBeNull();
    // Old rows stored 0.5 when there was no reading.
    expect(build({ markets: [resolved({ analysis: intent({ xLean: 0.5, xLeanState: undefined }) })] }).results[0].x).toBeNull();
  });

  it('counts 50% or more as YES, the rule the AI leaderboard states', () => {
    const at50 = intent({ xLean: 0.5, xLeanState: 'available' });
    expect(build({ markets: [resolved({ analysis: at50 })] }).results[0].x?.right).toBe(true);
    expect(build({ markets: [resolved({ analysis: at50, outcome: 'NO' })] }).results[0].x?.right).toBe(false);
  });

  it('keeps score separately, over the markets where each had a reading, and leaves cancelled markets out', () => {
    const a = build({
      markets: [
        resolved({ analysis: intent({ xLean: 0.9, xLeanState: 'available' }) }),
        resolved({ marketId: '0xm2', marketAddress: PCE, ammAddress: PCE_AMM, outcome: 'NO', analysis: intent({ xLean: 0.38, xLeanState: 'available' }) }),
        resolved({ marketId: '0xm3', marketAddress: '0x3', ammAddress: '0x3a', state: 'VOIDED', outcome: null, analysis: intent({ xLean: 0.9, xLeanState: 'available' }) }),
      ],
      events: [seed(FOMC_AMM), event('Swap', FOMC_AMM, { tokenIn: NO, amountIn: '9950248', amountOut: '3316582', protocolFee: '0' })],
      forecasts: [forecast('a', 0.6, stop - 9), forecast('b', 0.6, stop - 9), forecast('a', 0.6, stop - 9, '0xM2'), forecast('b', 0.6, stop - 9, '0xM2')],
    });
    expect(a.record).toEqual({ x: { right: 2, total: 2 }, market: { right: 1, total: 1 }, ai: { right: 1, total: 2 }, results: 2, allThree: 1 });
  });

  it('says the AI record is unknown when the forecasts could not be read', () => {
    expect(build({ markets: [resolved()], forecasts: null }).record.ai).toBeNull();
  });

  it('warns about small samples', () => {
    expect(recordNote(0)).toMatch(/No market has a final result yet/);
    expect(recordNote(4)).toBe('Only 4 results so far. That is far too few to say who forecasts best.');
    expect(recordNote(1)).toMatch(/^Only 1 result so far/);
    expect(recordNote(10)).toBe('10 results so far: an early sign, not proof.');
    expect(recordNote(50)).toBe('50 results so far.');
  });
});

describe('settlement proof', () => {
  const close = 1_798_070_400;
  const settled = market({ state: 'RESOLVED', outcome: 'YES', closeTime: close, requestKey: '0xABC' });
  const events = [
    event('OutcomeProposed', '0xoracle', { requestKey: '0xabc', price: '1', expiresAt: String(close + 7200) }),
    event('MarketResolved', FOMC, { marketId: '0xm1', outcome: 1, resolvedAt: String(close + 117_383) }),
  ];

  it('gives the result, source, rule, time to final and both transactions', () => {
    const [r] = build({ markets: [settled], events }).results;
    expect(r).toMatchObject({
      marketId: '0xm1', question: 'Will the Fed raise rates?', result: 'YES', sourceName: 'Federal Reserve', sourceUrl: 'https://www.federalreserve.gov/',
      rule: 'YES if the statement says so.', closedAt: close, finalAt: close + 117_383, secondsToFinal: 117_383, disputed: false, disputeSeconds: 86_400,
      proposedTx: events[0].tx, finalTx: events[1].tx, observed: null,
    });
  });

  it('shows a saved value when the settlement recorded one', () => {
    const observed = [{ marketId: '0xM1', provider: 'coingecko', value: '45120.5', at: '2026-12-24T00:00:30.000Z' }];
    expect(build({ markets: [settled], events, observed }).results[0].observed).toEqual({ provider: 'coingecko', value: '45120.5', at: '2026-12-24T00:00:30.000Z' });
  });

  it('marks a disputed result', () => {
    expect(build({ markets: [settled], events: [...events, event('OutcomeDisputed', '0xoracle', { requestKey: '0xABC' })] }).results[0].disputed).toBe(true);
  });

  it('counts from the early close when there was one, and from voidedAt for a cancelled market', () => {
    const a = build({
      markets: [market({ state: 'VOIDED', closeTime: close, closedEarlyAt: close - 1000 })],
      events: [event('MarketVoided', FOMC, { voidedAt: String(close + 500) })],
    });
    expect(a.results[0]).toMatchObject({ result: 'CANCELLED', secondsToFinal: 1500 });
  });

  it('leaves the time unknown when the final event is not in the index', () => {
    const a = build({ markets: [settled] });
    expect(a.results[0]).toMatchObject({ finalAt: null, secondsToFinal: null, finalTx: null, proposedTx: null });
    expect(a.medianSecondsToFinal).toBeNull();
  });

  it('gives the median time to final and lists the newest result first', () => {
    const other = '0x00000000000000000000000000000000000000B2';
    const a = build({
      markets: [settled, market({ marketId: '0xm2', marketAddress: other, state: 'RESOLVED', outcome: 'NO', closeTime: close })],
      events: [...events, event('MarketResolved', other, { resolvedAt: String(close + 200_000) })],
    });
    expect(a.results.map((r) => r.marketId)).toEqual(['0xm2', '0xm1']);
    expect(a.medianSecondsToFinal).toBe((117_383 + 200_000) / 2);
  });
});

describe('live markets', () => {
  it('counts open markets by topic and lists what closes next and what waits for a result', () => {
    const a = build({ markets: [
      market({ marketId: '0x1', category: 'SPORTS', closeTime: NOW + 9 * DAY }),
      market({ marketId: '0x2', category: 'SPORTS', closeTime: NOW + 2 * DAY, analysis: intent({ origin: 'calendar' }) }),
      market({ marketId: '0x3', category: 'CRYPTO', closeTime: NOW + 3 * DAY }),
      market({ marketId: '0x4', category: 'CRYPTO', state: 'CLOSED', closeTime: NOW - 60 }),
    ] });
    expect(a.live.topics).toEqual([{ key: 'sports', label: 'Sports', count: 2 }, { key: 'crypto', label: 'Crypto', count: 1 }]);
    expect(a.live.next.map((m) => [m.marketId, m.topic, m.label])).toEqual([['0x2', 'Sports', 'Probex pick'], ['0x3', 'Crypto', 'X Intent'], ['0x1', 'Sports', 'X Intent']]);
    expect(a.live.waiting.map((m) => m.marketId)).toEqual(['0x4']);
  });

  it('lists five at most', () => {
    expect(build({ markets: Array.from({ length: 8 }, (_, i) => market({ marketId: `0x${i}` })) }).live.next).toHaveLength(5);
  });
});

describe('formatSpan', () => {
  it.each([[30, 'under a minute'], [60, '1 minute'], [7200, '2 hours'], [5400, '1 hour 30 minutes'], [117_383, '1 day 8 hours'], [DAY, '1 day'], [12 * DAY + 18 * 3600, '12 days 18 hours']])('%i seconds is %s', (seconds, text) => {
    expect(formatSpan(seconds)).toBe(text);
  });
});
