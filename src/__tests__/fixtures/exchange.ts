/** One market and one order as the Rust server sends them. The hashes are worked out here from the words of the shared examples. */
import { readFileSync } from 'node:fs';
import { hashStruct } from 'viem';

const { terms } = JSON.parse(readFileSync('test/exchange/examples.json', 'utf8'));
const START = 1_800_000_000;
const times = { tradingEnds: START + 86_400, closeTime: START + 90_000, cancelTime: START + 90_000 + 5 * 86_400, disputeWindow: 86_400 };
const type = (name: string, t: string) => ({ name, type: t });

export const MARKET = hashStruct({
  primaryType: 'Market',
  types: { Market: [type('termsHash', 'bytes32'), type('tradingEnds', 'uint64'), type('closeTime', 'uint64'), type('cancelTime', 'uint64'), type('disputeWindow', 'uint64'), type('bond', 'uint128'), type('feeBps', 'uint16')] },
  data: { termsHash: terms.hash, tradingEnds: BigInt(times.tradingEnds), closeTime: BigInt(times.closeTime), cancelTime: BigInt(times.cancelTime), disputeWindow: BigInt(times.disputeWindow), bond: 50_000_000n, feeBps: 100 },
});

export const marketJson = (): Record<string, unknown> => ({
  id: MARKET, category: terms.category, question: terms.question, rule: terms.rule, ifUnclear: terms.ifUnclear, sourceName: terms.sourceName, sourceUrl: terms.sourceUrl,
  termsText: terms.text, termsHash: terms.hash, ...times, bond: '50000000', feeBps: 100, status: 'new', outcome: null, paused: false, trading: true, locked: '0',
  book: { bids: [], asks: [] }, lastMatch: null, volume: '0', now: START,
});

export const orderJson = (): Record<string, unknown> => ({
  hash: `0x${'cd'.repeat(32)}`, market: MARKET, wallet: `0x${'1'.repeat(40)}`, buy: true, yes: true, priceCents: 40, amount: '10000000', filled: '0',
  state: 'waiting', reason: null, placedAt: START, expiry: START + 86_400, maxFeeBps: 100, epoch: '0', salt: '7', fills: [],
});

export const WALLET = `0x${'1'.repeat(40)}`;
const NONE = { bought: '0', paid: '0', sold: '0', got: '0', fees: '0' };
export const lineJson = (over: object = {}) => ({ kind: 'buy', yes: '4000000', no: '0', cents: 40, usdc: '1600000', fee: '16000', held: false, at: START, tx: `0x${'ab'.repeat(32)}`, ...over });
/** 4 YES bought at 40 cents, with a fee. */
export const historyJson = (over: object = {}) => ({ yes: { ...NONE, bought: '4000000', paid: '1600000', fees: '16000' }, no: NONE, merged: '0', paidOut: '0', lines: [lineJson()], older: 0, ...over });
export const holdingJson = (over: object = {}, market: object = {}) => ({ market: { ...marketJson(), status: 'open', locked: '4000000', volume: '4000000', ...market }, yes: '4000000', no: '0', history: historyJson(), ...over });
export const portfolioJson = (over: object = {}): Record<string, unknown> => ({
  wallet: WALLET, usdc: '98384999', needed: '0', held: '0', complete: true, orders: [], markets: [holdingJson()], otherMarkets: [], now: START, ...over,
});

/** Two traders, one pair market, nothing settled. `now` is a day after START. */
export const analyticsJson = (over: object = {}): Record<string, unknown> => ({
  markets: [{ ...marketJson(), status: 'open', locked: '4000000', volume: '4000000', lastMatch: { yesCents: 40, at: START } }],
  trading: { volume: '4000000', matches: 1, wallets: 2, fees: '24000', days: [{ day: START - START % 86_400, volume: '4000000', matches: 1 }], markets: [{ id: MARKET, volume: '4000000', matches: 1, wallets: 2 }], otherMarkets: 0 },
  money: { held: '4024000', owed: '4024000', locked: '4000000', bonds: '0', kept: '0', fees: '24000' },
  settlements: [], now: START + 100, ...over,
});
export const emptyAnalytics = (): Record<string, unknown> => ({
  markets: [], trading: { volume: '0', matches: 0, wallets: 0, fees: '0', days: [], markets: [], otherMarkets: 0 },
  money: { held: '0', owed: '0', locked: '0', bonds: '0', kept: '0', fees: '0' }, settlements: [], now: START,
});
