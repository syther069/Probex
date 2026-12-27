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
  state: 'waiting', reason: null, placedAt: START, expiry: START + 86_400, fills: [],
});
