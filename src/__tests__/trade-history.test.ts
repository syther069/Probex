import { describe, expect, it } from 'vitest';
import { buildHistory, type HistoryInput, type WalletEvent, type WalletTransfer } from '@/lib/trade-history';

const ME = '0xD2D9e18483eCF90b799Ce31C5bbAcb28aC8fb7Ad';
const OTHER = '0x2222222222222222222222222222222222222222';
const ZERO = '0x0000000000000000000000000000000000000000';
const ROUTER = '0xBb8422502bE9160C77AfD72a865C4790A0C1EB44';
const MARKET = '0x848Fb491e725653B7096C42B2e386B045bB624ff';
const YES = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const NO = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ID = `0x${'1'.repeat(64)}`;
const U = 1_000_000n;

let n = 0;
/** One transaction: its event, and the tokens it moved for the wallet (+ in, - out). */
function tx(block: number, event: [string, Record<string, unknown>] | null, moved: { yes?: bigint; no?: bigint }) {
  const hash = `0x${(++n).toString(16).padStart(64, '0')}`;
  const events: WalletEvent[] = event ? [{ eventName: event[0], payload: event[1], hash, logIndex: 9, block }] : [];
  const transfers: WalletTransfer[] = ([[YES, moved.yes], [NO, moved.no]] as const).flatMap(([token, amount], i) => (!amount ? [] : [{
    token, hash, logIndex: i, block, amount: amount > 0n ? amount : -amount, from: amount > 0n ? ROUTER : ME, to: amount > 0n ? ME : ZERO,
  }]));
  return { events, transfers };
}
const buy = (yes: boolean, usdcIn: bigint, tokensOut: bigint, block = 10, over: Record<string, unknown> = {}) =>
  tx(block, ['Bought', { market: MARKET, payer: ME, recipient: ME, yes, usdcIn: String(usdcIn), pairs: '1', tokensOut: String(tokensOut), ...over }], yes ? { yes: tokensOut } : { no: tokensOut });
const sell = (yes: boolean, tokensIn: bigint, usdcOut: bigint, block = 20) =>
  tx(block, ['Sold', { market: MARKET, seller: ME, recipient: ME, yes, tokensIn: String(tokensIn), usdcOut: String(usdcOut) }], yes ? { yes: -tokensIn } : { no: -tokensIn });
const claim = (outcome: 1 | 2, amount: bigint, block = 30) =>
  tx(block, ['WinningsRedeemed', { marketId: ID, account: ME, outcome, amount: String(amount) }], outcome === 1 ? { yes: -amount } : { no: -amount });

function history(trades: ReturnType<typeof tx>[], over: Partial<HistoryInput> = {}) {
  return buildHistory({
    wallet: ME.toLowerCase(), market: { marketId: ID, marketAddress: MARKET, yesToken: YES, noToken: NO }, stage: { stage: 'trading' }, yesPrice: 500_000n,
    held: { yes: 0n, no: 0n }, events: trades.flatMap((t) => t.events), transfers: trades.flatMap((t) => t.transfers), timeOf: (block) => 1_000 + block, ...over,
  });
}

describe('buildHistory: what happened to a market', () => {
  it('is nothing for a wallet that never touched the market', () => {
    expect(history([])).toBeNull();
  });

  it('open: shares, average price, amount paid, and what it is worth so far', () => {
    const entry = history([buy(true, 10n * U, 13_266_830n)], { held: { yes: 13_266_830n, no: 0n }, yesPrice: 800_000n })!;
    expect(entry).toMatchObject({ status: 'open', side: 'YES', result: null, paidRaw: '10000000', receivedRaw: '0', valueRaw: '10613464', pnlRaw: '613464', final: false, firstAt: 1_010, lastAt: 1_010 });
    expect(entry.sides).toEqual([{ token: 'YES', boughtRaw: '13266830', heldRaw: '13266830', paidRaw: '10000000', avgPriceMicro: '753759' }]);
    expect(entry.trades).toEqual([{ kind: 'buy', side: 'YES', tokensRaw: '13266830', usdcRaw: '10000000', hash: expect.stringMatching(/^0x/), block: 10, at: 1_010 }]);
  });

  it.each([[{ stage: 'closed' } as const], [{ stage: 'proposed', disputeDeadline: 5 } as const]])('waiting while there is no result (%o)', (stage) => {
    expect(history([buy(true, 10n * U, 13n * U)], { held: { yes: 13n * U, no: 0n }, stage })).toMatchObject({ status: 'waiting', result: null, final: false });
  });

  it('won: the claim is certain, so the profit is final', () => {
    expect(history([buy(true, 10n * U, 13n * U)], { held: { yes: 13n * U, no: 0n }, stage: { stage: 'resolved', outcome: 'YES' }, yesPrice: null }))
      .toMatchObject({ status: 'won', result: 'YES', valueRaw: '13000000', pnlRaw: '3000000', final: true });
  });

  it('claimed: the tokens are gone, the market stays with what it paid', () => {
    const entry = history([buy(true, 10n * U, 13n * U), claim(1, 13n * U)], { stage: { stage: 'resolved', outcome: 'YES' } })!;
    expect(entry).toMatchObject({ status: 'claimed', result: 'YES', paidRaw: '10000000', receivedRaw: '13000000', pnlRaw: '3000000', final: true, lastAt: 1_030 });
    expect(entry.trades.map((t) => [t.kind, t.side, t.usdcRaw])).toEqual([['buy', 'YES', '10000000'], ['claim', 'YES', '13000000']]);
  });

  it('lost: everything paid is gone', () => {
    expect(history([buy(false, 4n * U, 9n * U)], { held: { yes: 0n, no: 9n * U }, stage: { stage: 'resolved', outcome: 'YES' } }))
      .toMatchObject({ status: 'lost', side: 'NO', result: 'YES', valueRaw: '0', pnlRaw: '-4000000', final: true });
  });

  it('sold out before the result: still in the history, with the result the market got later', () => {
    const trades = [buy(true, 10n * U, 13n * U), sell(true, 13n * U, 11n * U)];
    expect(history(trades)).toMatchObject({ status: 'sold', result: null, receivedRaw: '11000000', pnlRaw: '1000000', final: true });
    expect(history(trades, { stage: { stage: 'resolved', outcome: 'NO' } })).toMatchObject({ status: 'sold', result: 'NO', pnlRaw: '1000000' });
    // A sale leaves a few millionths of a token behind; that is not a position.
    const leftovers = tx(20, null, { yes: 3n, no: 9_999n }).transfers.map((t) => ({ ...t, hash: trades[1].events[0].hash, logIndex: t.logIndex + 5 }));
    expect(history(trades, { held: { yes: 3n, no: 9_999n }, transfers: [...trades.flatMap((t) => t.transfers), ...leftovers] })).toMatchObject({ status: 'sold', pnlRaw: '1000000' });
  });

  it('cancelled: the refund is half a USDC for each token, ready and then paid', () => {
    const bought = buy(true, 10n * U, 13n * U);
    expect(history([bought], { held: { yes: 13n * U, no: 0n }, stage: { stage: 'voided' } })).toMatchObject({ status: 'refund', result: 'CANCELLED', valueRaw: '6500000', pnlRaw: '-3500000', final: true });
    const refund = tx(30, ['VoidRedemption', { marketId: ID, account: ME, yesAmount: '13000000', noAmount: '0', payout: '6500000' }], { yes: -13n * U });
    const entry = history([bought, refund], { stage: { stage: 'voided' } })!;
    expect(entry).toMatchObject({ status: 'refunded', result: 'CANCELLED', receivedRaw: '6500000', pnlRaw: '-3500000' });
    expect(entry.trades[1]).toMatchObject({ kind: 'refund', side: 'YES', tokensRaw: '13000000', usdcRaw: '6500000' });
  });

  it('both sides: each has its own shares and average, and only the winner is claimed', () => {
    const trades = [buy(true, 5n * U, 10n * U), buy(false, 6n * U, 12n * U, 11)];
    const entry = history(trades, { held: { yes: 10n * U, no: 12n * U }, stage: { stage: 'resolved', outcome: 'NO' } })!;
    expect(entry).toMatchObject({ side: 'BOTH', status: 'won', valueRaw: '12000000', pnlRaw: '1000000' });
    expect(entry.sides.map((s) => [s.token, s.avgPriceMicro])).toEqual([['YES', '500000'], ['NO', '500000']]);
    // The losing tokens stay in the wallet for ever. They do not turn a claimed win into a loss.
    expect(history([...trades, claim(2, 12n * U)], { held: { yes: 10n * U, no: 0n }, stage: { stage: 'resolved', outcome: 'NO' } })).toMatchObject({ status: 'claimed', pnlRaw: '1000000' });
  });

  it('merging a YES and NO pair is money back', () => {
    const merge = tx(25, ['PairsRedeemed', { marketId: ID, account: ME, amount: '5000000' }], { yes: -5n * U, no: -5n * U });
    expect(history([buy(true, 3n * U, 5n * U), buy(false, 3n * U, 5n * U, 11), merge]))
      .toMatchObject({ status: 'sold', receivedRaw: '5000000', pnlRaw: '-1000000', trades: [{}, {}, { kind: 'merge', side: 'BOTH', tokensRaw: '5000000', usdcRaw: '5000000' }] });
  });

  it('another wallet\'s trades and another market\'s never count', () => {
    const mine = buy(true, 10n * U, 13n * U);
    const others = [buy(true, 99n * U, 99n * U, 12, { payer: OTHER, recipient: OTHER }).events, buy(true, 99n * U, 99n * U, 12, { market: OTHER }).events].flat();
    expect(history([mine], { events: [...mine.events, ...others], held: { yes: 13n * U, no: 0n } })).toMatchObject({ paidRaw: '10000000', trades: [{}] });
  });

  it('counts a row once when it comes from the index and from the chain', () => {
    const trade = buy(true, 10n * U, 13n * U);
    expect(history([trade, trade], { held: { yes: 13n * U, no: 0n } })).toMatchObject({ paidRaw: '10000000', trades: [{}], known: true });
  });
});

describe('buildHistory: unknown is unknown, never zero', () => {
  const unknown = { known: false, paidRaw: null, receivedRaw: null, pnlRaw: null };

  it('when the wallet holds more or fewer tokens than its trades explain', () => {
    const entry = history([buy(true, 10n * U, 13n * U)], { held: { yes: 20n * U, no: 0n } })!;
    expect(entry).toMatchObject({ ...unknown, status: 'open', valueRaw: '10000000' });
    expect(entry.sides[0]).toMatchObject({ heldRaw: '20000000', paidRaw: null, avgPriceMicro: null });
    expect(history([], { held: { yes: 20n * U, no: 0n } })).toMatchObject({ ...unknown, status: 'open', side: 'YES', trades: [], firstAt: null });
  });

  it('when tokens came or went without a trade', () => {
    const entry = history([buy(true, 10n * U, 13n * U), tx(15, null, { yes: 2n * U })], { held: { yes: 15n * U, no: 0n } })!;
    expect(entry).toMatchObject(unknown);
    expect(entry.trades[1]).toMatchObject({ kind: 'received', side: 'YES', tokensRaw: '2000000', usdcRaw: null });
    expect(history([buy(true, 10n * U, 13n * U), tx(15, null, { yes: -13n * U })])!.trades[1]).toMatchObject({ kind: 'sent', tokensRaw: '13000000' });
  });

  it('when somebody else paid', () => {
    expect(history([buy(true, 10n * U, 13n * U, 10, { payer: OTHER })], { held: { yes: 13n * U, no: 0n } })).toMatchObject(unknown);
  });

  it('when there is no price: the value and the profit, but not what was paid', () => {
    expect(history([buy(true, 10n * U, 13n * U)], { held: { yes: 13n * U, no: 0n }, yesPrice: null })).toMatchObject({ known: true, paidRaw: '10000000', valueRaw: null, pnlRaw: null });
  });

  it('when a block time could not be read', () => {
    expect(history([buy(true, 10n * U, 13n * U)], { held: { yes: 13n * U, no: 0n }, timeOf: () => null })).toMatchObject({ firstAt: null, lastAt: null, trades: [{ at: null }] });
  });

  it('a market the chain could not be asked about shows its stored tokens and offers nothing', () => {
    expect(history([buy(true, 10n * U, 13n * U)], { held: null, stage: { stage: 'closed' } })).toMatchObject({ status: 'waiting', known: true, sides: [{ heldRaw: '13000000' }] });
  });
});
