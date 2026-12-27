/**
 * Writes test/exchange/examples.json: the matching, rounding and signature rules as examples that any language can test
 * against. The numbers come from this small reference matcher and the hashes from viem, not from the contract.
 *
 *   node test/exchange/make-examples.mjs           writes the file
 *   node test/exchange/make-examples.mjs --check   fails when the file is not what this script writes
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { privateKeyToAccount } from 'viem/accounts';
import { hashTypedData, hashStruct, keccak256, toHex } from 'viem';

const LOT = 10_000n; // 0.01 token
const domain = { name: 'Probex Exchange', version: '1', chainId: 5042, verifyingContract: '0x1000000000000000000000000000000000000e5c' };
const types = {
  Market: [['bytes32', 'termsHash'], ['uint64', 'tradingEnds'], ['uint64', 'closeTime'], ['uint64', 'cancelTime'], ['uint64', 'disputeWindow'], ['uint128', 'bond'], ['uint16', 'feeBps']],
  Order: [['address', 'wallet'], ['bytes32', 'marketId'], ['bool', 'buy'], ['bool', 'yes'], ['uint8', 'priceCents'], ['uint128', 'amount'], ['uint16', 'maxFeeBps'], ['uint64', 'expiry'], ['uint64', 'epoch'], ['uint256', 'salt']],
};
for (const k of Object.keys(types)) types[k] = types[k].map(([type, name]) => ({ type, name }));

const START = 1_800_000_000n;
const market = { termsHash: keccak256(toHex('example market')), tradingEnds: START + 86_400n, closeTime: START + 90_000n, cancelTime: START + 90_000n + 5n * 86_400n + 7_200n, disputeWindow: 86_400n, bond: 50_000_000n, feeBps: 50 };
const idAt = (feeBps) => hashStruct({ primaryType: 'Market', types, data: { ...market, feeBps } });
// Test keys: small numbers, never real wallets.
const KEYS = [1001, 1002, 1003, 1004];
const wallets = KEYS.map((k) => privateKeyToAccount(toHex(BigInt(k), { size: 32 })).address);

const min = (a, b) => (a < b ? a : b);
/** Does a new order match a waiting one? The waiting order's price is used. */
function crosses(taker, maker) {
  if (taker.wallet === maker.wallet) return false;
  if (taker.yes === maker.yes) return taker.buy !== maker.buy && (taker.buy ? taker.priceCents >= maker.priceCents : taker.priceCents <= maker.priceCents);
  if (taker.buy !== maker.buy) return false;
  const sum = taker.priceCents + maker.priceCents;
  return taker.buy ? sum >= 100 : sum <= 100;
}
/** What the new order pays or gets per token, in cents. */
const takerCents = (taker, maker) => (taker.yes === maker.yes ? maker.priceCents : 100 - maker.priceCents);

class Book {
  constructor(usdc, limit, feeBps) { this.limit = BigInt(limit); this.feeBps = BigInt(feeBps); this.usdc = [...usdc]; this.tokens = usdc.map(() => ({ yes: 0n, no: 0n })); this.pairs = 0n; this.fees = 0n; this.waiting = []; }
  /** Best price for the new order first, then the oldest. */
  place(order, rest = true) {
    const fills = []; let left = order.amount; const side = (o) => (o.yes ? 'yes' : 'no');
    const queue = this.waiting.filter((m) => m.left > 0n && crosses(order, m.order))
      .sort((a, b) => (order.buy ? 1 : -1) * (takerCents(order, a.order) - takerCents(order, b.order)) || a.at - b.at);
    for (const m of queue) {
      if (left === 0n) break;
      const o = m.order; let amount = min(left, m.left);
      if (order.buy && order.yes !== o.yes) { // a new pair needs room under the limit, in whole steps
        const room = this.limit - this.pairs; amount = min(amount, room - room % LOT);
        if (amount === 0n) continue;
      }
      const makerUsdc = amount * BigInt(o.priceCents) / 100n; const takerUsdc = amount * BigInt(takerCents(order, o)) / 100n;
      const fee = (takerUsdc * this.feeBps + 9_999n) / 10_000n;
      const [t, k] = [order.by, o.by];
      this.usdc[t] += order.buy ? -(takerUsdc + fee) : takerUsdc - fee; this.usdc[k] += o.buy ? -makerUsdc : makerUsdc;
      this.tokens[t][side(order)] += order.buy ? amount : -amount; this.tokens[k][side(o)] += o.buy ? amount : -amount;
      if (order.yes !== o.yes) this.pairs += order.buy ? amount : -amount;
      this.fees += fee; left -= amount; m.left -= amount;
      fills.push({ maker: m.at, amount, priceCents: o.priceCents, takerUsdc, makerUsdc, fee });
    }
    if (rest) this.waiting.push({ order, left, at: order.at });
    return fills;
  }
}

function build(name, usdc, list, limit = 1_000_000_000n, feeBps = market.feeBps) {
  const marketId = idAt(feeBps); const book = new Book(usdc, limit, feeBps); const orders = []; const steps = [];
  for (const [by, buy, yes, priceCents, hundredths] of list) {
    const at = orders.length;
    const order = { by, at, wallet: wallets[by], marketId, buy, yes, priceCents, amount: BigInt(hundredths) * LOT, maxFeeBps: feeBps, expiry: START + 80_000n, epoch: 0n, salt: BigInt(at + 1) };
    orders.push({ by, buy, yes, priceCents, amount: order.amount, maxFeeBps: feeBps, expiry: order.expiry, epoch: 0n, salt: order.salt, hash: hashStruct({ primaryType: 'Order', types, data: order }), digest: hashTypedData({ domain, types, primaryType: 'Order', message: order }) });
    steps.push({ order: at, fills: book.place(order) });
  }
  return { name, feeBps, marketId, limit, startUsdc: usdc, orders, steps, end: { usdc: book.usdc, yes: book.tokens.map((x) => x.yes), no: book.tokens.map((x) => x.no), pairs: book.pairs, fees: book.fees } };
}

const [BUY, SELL, YES, NO] = [true, false, true, false];
const rich = [1_000_000_000n, 1_000_000_000n, 1_000_000_000n, 1_000_000_000n];
const cases = [
  build('a YES buy and a NO buy make a pair', rich, [[0, BUY, YES, 40, 1000], [1, BUY, NO, 60, 1000]]),
  build('the newer order gets the better price', rich, [[0, BUY, YES, 55, 1000], [1, BUY, NO, 60, 1000]]),
  build('prices that do not reach 1 USDC do not match', rich, [[0, BUY, YES, 40, 1000], [1, BUY, NO, 59, 1000]]),
  build('a buy takes tokens from a sale of the same side', rich, [[0, BUY, YES, 40, 1000], [1, BUY, NO, 60, 1000], [0, SELL, YES, 70, 400], [2, BUY, YES, 75, 1000]]),
  build('a sale meets a waiting buy at the price of the buy', rich, [[0, BUY, YES, 40, 1000], [1, BUY, NO, 60, 1000], [2, BUY, YES, 52, 300], [0, SELL, YES, 45, 1000]]),
  build('a YES sale and a NO sale end a pair', rich, [[0, BUY, YES, 40, 1000], [1, BUY, NO, 60, 1000], [0, SELL, YES, 30, 700], [1, SELL, NO, 65, 1000]]),
  build('best price first, then the oldest, across both kinds of match', rich, [[0, BUY, YES, 40, 1000], [1, BUY, NO, 60, 1000], [0, SELL, YES, 45, 200], [2, BUY, NO, 57, 300], [3, BUY, NO, 57, 300], [0, SELL, YES, 41, 100], [1, BUY, YES, 50, 850]]),
  build('a wallet never matches itself', rich, [[0, BUY, YES, 60, 500], [0, BUY, NO, 60, 500], [1, BUY, NO, 45, 500]]),
  build('the limit leaves room for a part, and a sale needs none', rich, [[0, BUY, YES, 50, 1000], [1, BUY, NO, 50, 1000], [2, BUY, YES, 52, 800], [3, BUY, YES, 51, 800], [1, SELL, NO, 50, 100], [0, BUY, NO, 50, 1200], [1, SELL, NO, 50, 300], [0, SELL, YES, 50, 300], [0, BUY, NO, 50, 100]], 15_009_999n),
  build('the fee rounds up to the next unit', rich, [[0, BUY, YES, 99, 1], [1, BUY, NO, 1, 1], [0, BUY, NO, 67, 3], [1, BUY, YES, 33, 3]]),
];
// A long random stream with a fixed start, so the file is always the same.
let state = 42n;
const next = (n) => { state = (state * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n); return Number((state >> 33n) % BigInt(n)); };
{
  const list = []; const probe = new Book(rich, 1_000_000_000n, market.feeBps); // only sells what the wallet has left to sell
  const free = wallets.map(() => ({ yes: 0n, no: 0n }));
  while (list.length < 60) {
    const by = next(4); const yes = next(2) === 0; let buy = next(3) > 0; const key = yes ? 'yes' : 'no';
    const waitingSell = probe.waiting.filter((w) => w.order.by === by && !w.order.buy && w.order.yes === yes).reduce((s, w) => s + w.left, 0n);
    free[by][key] = probe.tokens[by][key] - waitingSell;
    let hundredths = 1 + next(900);
    if (!buy) { const most = Number(free[by][key] / LOT); if (most === 0) buy = true; else hundredths = 1 + next(most); }
    const row = [by, buy, yes, 30 + next(41), hundredths];
    probe.place({ by, at: list.length, wallet: wallets[by], buy, yes, priceCents: row[3], amount: BigInt(hundredths) * LOT });
    list.push(row);
  }
  cases.push(build('sixty random orders', rich, list));
  // The launch fee, 1%. Orders come in steps of 0.01 token, so here it is always a whole number of units: nothing is rounded.
  const one = (name, orders, limit) => cases.push(build(`at 1%: ${name}`, rich, orders, limit, 100));
  one('the smallest orders pay the exact fee', [[0, BUY, YES, 99, 1], [1, BUY, NO, 1, 1], [0, BUY, NO, 67, 3], [1, BUY, YES, 33, 3]]);
  one('a fill in many parts costs the same fee as in one', [[0, BUY, YES, 37, 1], [2, BUY, YES, 37, 2], [3, BUY, YES, 37, 7], [1, BUY, NO, 63, 10], [0, BUY, YES, 37, 10], [1, BUY, NO, 63, 10]]);
  one('a seller pays it out of the money, in a sale and at the end of a pair', [[0, BUY, YES, 41, 1001], [1, BUY, NO, 59, 1001], [2, BUY, YES, 43, 333], [0, SELL, YES, 43, 333], [0, SELL, YES, 29, 667], [1, SELL, NO, 53, 1001]]);
  one('the limit leaves room for a part', [[0, BUY, YES, 53, 1000], [1, BUY, NO, 47, 1000]], 7_009_999n);
  one('thirty random orders', list.slice(0, 30));
}

// The words of a market and their hash. Written here by hand, not by the Rust code that also writes them.
const words = { category: 'economics', question: 'Will US inflation for November be 3.0% or higher?', rule: 'YES if the 12-month CPI-U change for November 2026 in the first BLS release is 3.0% or higher. NO if it is lower.', ifUnclear: 'The market is cancelled, and every token pays 0.50 USDC.', sourceName: 'US Bureau of Labor Statistics \u2013 CPI', sourceUrl: 'https://www.bls.gov/news.release/cpi.nr0.htm' };
const termsText = ['Probex market terms, version 1', `Category: ${words.category}`, `Question: ${words.question}`, `Rule: ${words.rule}`, `If unclear: ${words.ifUnclear}`, `Source: ${words.sourceName}`, `Source address: ${words.sourceUrl}`].join('\n');

const out = {
  about: 'Matching rules of the Probex exchange. Format: test/exchange/README.md. Written by make-examples.mjs.',
  lot: LOT, start: START, domain, market: { ...market, id: idAt(market.feeBps) }, keys: KEYS, wallets,
  typeHashes: { Market: keccak256(toHex('Market(bytes32 termsHash,uint64 tradingEnds,uint64 closeTime,uint64 cancelTime,uint64 disputeWindow,uint128 bond,uint16 feeBps)')), Order: keccak256(toHex('Order(address wallet,bytes32 marketId,bool buy,bool yes,uint8 priceCents,uint128 amount,uint16 maxFeeBps,uint64 expiry,uint64 epoch,uint256 salt)')) },
  terms: { ...words, text: termsText, hash: keccak256(toHex(termsText)) },
  cases,
};
const text = `${JSON.stringify(out, (_, v) => (typeof v === 'bigint' ? Number(v) : v), 1)}\n`;
const file = new URL('./examples.json', import.meta.url);
if (process.argv.includes('--check')) {
  if (readFileSync(file, 'utf8').replace(/\r\n/g, '\n') !== text) { console.error('examples.json is not what this script writes'); process.exit(1); }
  console.log('examples.json is up to date');
} else writeFileSync(file, text);
