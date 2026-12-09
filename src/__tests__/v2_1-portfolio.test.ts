import { describe, expect, it } from 'vitest';
import {
  claimFor,
  costBasis,
  isPortfolioAddress,
  netHoldings,
  positionValueRaw,
  settlementStage,
  summarizeClaims,
  yesPriceMicro,
} from '@/lib/v2_1-portfolio';

const W = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const ZERO = '0x0000000000000000000000000000000000000000';
const YES = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const NO = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

describe('isPortfolioAddress', () => {
  it('accepts only 20-byte hex addresses', () => {
    expect(isPortfolioAddress(W)).toBe(true);
    expect(isPortfolioAddress('0x123')).toBe(false);
    expect(isPortfolioAddress('')).toBe(false);
    expect(isPortfolioAddress(`${W}00`)).toBe(false);
    expect(isPortfolioAddress("0x'; drop table markets_v2; --")).toBe(false);
  });
});

describe('netHoldings', () => {
  it('is transfers in minus transfers out per token, case-insensitive on the wallet', () => {
    const map = netHoldings(W, [
      { token: YES, from: ZERO, to: W.toUpperCase().replace('0X', '0x'), amount: '5000000' },
      { token: YES, from: W, to: OTHER, amount: '2000000' },
      { token: NO, from: OTHER, to: W, amount: '1000000' },
      { token: NO, from: W, to: ZERO, amount: 250_000n },
    ]);
    expect(map.get(YES)).toBe(3_000_000n);
    expect(map.get(NO)).toBe(750_000n);
  });
  it('ignores transfers that do not involve the wallet and drops zero balances', () => {
    const map = netHoldings(W, [
      { token: YES, from: OTHER, to: ZERO, amount: '9' },
      { token: NO, from: ZERO, to: W, amount: '5' },
      { token: NO, from: W, to: OTHER, amount: '5' },
    ]);
    expect(map.size).toBe(0);
  });
  it('counts a self transfer as neutral', () => {
    const map = netHoldings(W, [
      { token: YES, from: ZERO, to: W, amount: '10' },
      { token: YES, from: W, to: W, amount: '4' },
    ]);
    expect(map.get(YES)).toBe(10n);
  });
});

describe('settlementStage', () => {
  const base = {
    marketState: 'OPEN', oracleState: 'NONE', outcome: null as string | null,
    closeTime: 10_000, tradingCutoff: 900, closedEarlyAt: null as number | null,
    nowSec: 5_000, disputeDeadline: null as number | null,
  };
  it('is trading before the cutoff', () => {
    expect(settlementStage(base)).toEqual({ stage: 'trading' });
  });
  it('is closed once the cutoff passes or the market closed early', () => {
    expect(settlementStage({ ...base, nowSec: 9_100 }).stage).toBe('closed');
    expect(settlementStage({ ...base, closedEarlyAt: 4_000 }).stage).toBe('closed');
    expect(settlementStage({ ...base, marketState: 'CLOSED' }).stage).toBe('closed');
  });
  it('is proposed with the dispute deadline while an outcome can still be disputed', () => {
    expect(settlementStage({ ...base, marketState: 'CLOSED', oracleState: 'PROPOSED', disputeDeadline: 12_000, nowSec: 11_000 }))
      .toEqual({ stage: 'proposed', disputeDeadline: 12_000 });
    expect(settlementStage({ ...base, marketState: 'CLOSED', oracleState: 'DISPUTED', nowSec: 11_000 }))
      .toEqual({ stage: 'proposed', disputeDeadline: null });
  });
  it('is resolved with the outcome', () => {
    expect(settlementStage({ ...base, marketState: 'RESOLVED', oracleState: 'SETTLED', outcome: 'NO' }))
      .toEqual({ stage: 'resolved', outcome: 'NO' });
  });
  it('is voided', () => {
    expect(settlementStage({ ...base, marketState: 'VOIDED', oracleState: 'SETTLED', outcome: 'UNDETERMINED' }))
      .toEqual({ stage: 'voided' });
  });
  it('keeps an undetermined resolution as resolved without a winner', () => {
    expect(settlementStage({ ...base, marketState: 'RESOLVED', outcome: 'UNDETERMINED' }))
      .toEqual({ stage: 'resolved', outcome: 'UNDETERMINED' });
  });
});

describe('claimFor', () => {
  it('offers redeemWinning for the winning side only', () => {
    expect(claimFor({ stage: 'resolved', outcome: 'YES' }, 7n, 3n)).toEqual({ kind: 'winning', amount: 7n, payout: 7n });
    expect(claimFor({ stage: 'resolved', outcome: 'NO' }, 7n, 3n)).toEqual({ kind: 'winning', amount: 3n, payout: 3n });
  });
  it('offers nothing when the wallet holds only losing tokens', () => {
    expect(claimFor({ stage: 'resolved', outcome: 'YES' }, 0n, 9n)).toBeNull();
    expect(claimFor({ stage: 'resolved', outcome: 'NO' }, 9n, 0n)).toBeNull();
  });
  it('offers redeemVoided with both balances and a half-unit payout', () => {
    expect(claimFor({ stage: 'voided' }, 5n, 3n)).toEqual({ kind: 'voided', yes: 5n, no: 3n, payout: 4n });
    expect(claimFor({ stage: 'voided' }, 4n, 0n)).toEqual({ kind: 'voided', yes: 4n, no: 0n, payout: 2n });
  });
  it('offers nothing for a void that pays zero or an empty wallet', () => {
    expect(claimFor({ stage: 'voided' }, 1n, 0n)).toBeNull();
    expect(claimFor({ stage: 'voided' }, 0n, 0n)).toBeNull();
  });
  it('offers nothing before settlement or for an undetermined resolution', () => {
    expect(claimFor({ stage: 'trading' }, 5n, 5n)).toBeNull();
    expect(claimFor({ stage: 'closed' }, 5n, 5n)).toBeNull();
    expect(claimFor({ stage: 'proposed', disputeDeadline: 1 }, 5n, 5n)).toBeNull();
    expect(claimFor({ stage: 'resolved', outcome: 'UNDETERMINED' }, 5n, 5n)).toBeNull();
    expect(claimFor({ stage: 'resolved' }, 5n, 5n)).toBeNull();
  });
});

describe('summarizeClaims', () => {
  it('counts only rows that carry a claim and sums the payout', () => {
    const summary = summarizeClaims([
      { marketId: 'a', claim: { kind: 'winning', amount: 5n, payout: 5n } },
      { marketId: 'b', claim: null },
      { marketId: 'c', claim: { kind: 'voided', yes: 3n, no: 1n, payout: 2n } },
    ]);
    expect(summary.markets).toEqual(['a', 'c']);
    expect(summary.payout).toBe(7n);
  });
});

describe('prices and value', () => {
  it('prices YES as the NO reserve share', () => {
    expect(yesPriceMicro(300n, 700n)).toBe(700_000n);
    expect(yesPriceMicro(0n, 700n)).toBeNull();
  });
  it('values tokens at the AMM price per side', () => {
    expect(positionValueRaw('YES', 10_000_000n, 700_000n)).toBe(7_000_000n);
    expect(positionValueRaw('NO', 10_000_000n, 700_000n)).toBe(3_000_000n);
    expect(positionValueRaw('YES', 10n, null)).toBeNull();
  });
  it('values resolved winners at one unit and losers at zero', () => {
    expect(positionValueRaw('YES', 10n, 1n, { stage: 'resolved', outcome: 'YES' })).toBe(10n);
    expect(positionValueRaw('NO', 10n, 1n, { stage: 'resolved', outcome: 'YES' })).toBe(0n);
  });
  it('gives no AMM value for a voided market', () => {
    expect(positionValueRaw('YES', 10n, 500_000n, { stage: 'voided' })).toBeNull();
  });
});

describe('costBasis', () => {
  const MKT = '0xcccccccccccccccccccccccccccccccccccccccc';
  const events = [
    { eventName: 'Bought', payload: { market: MKT, payer: W, recipient: W, yes: true, usdcIn: '5000000', pairs: '4000000', tokensOut: '9000000' } },
    { eventName: 'Bought', payload: { market: MKT, payer: OTHER, recipient: W, yes: true, usdcIn: '1000000', pairs: '0', tokensOut: '1500000' } },
    { eventName: 'Sold', payload: { market: MKT, seller: W, recipient: W, yes: true, tokensIn: '2000000', usdcOut: '1200000' } },
    { eventName: 'Bought', payload: { market: MKT, payer: W, recipient: W, yes: false, usdcIn: '2000000', pairs: '0', tokensOut: '2500000' } },
    { eventName: 'Bought', payload: { market: OTHER, payer: OTHER, recipient: OTHER, yes: true, usdcIn: '9', pairs: '0', tokensOut: '9' } },
  ];
  it('sums spend on the wallet side and subtracts sale proceeds, per side', () => {
    const basis = costBasis(W, MKT, events);
    expect(basis.YES).toEqual({ spent: 6_000_000n, proceeds: 1_200_000n, net: 4_800_000n });
    expect(basis.NO).toEqual({ spent: 2_000_000n, proceeds: 0n, net: 2_000_000n });
  });
  it('is null for a side with no recorded buys', () => {
    const basis = costBasis(W, '0xdddddddddddddddddddddddddddddddddddddddd', events);
    expect(basis.YES).toBeNull();
    expect(basis.NO).toBeNull();
  });
  it('skips malformed rows', () => {
    const basis = costBasis(W, MKT, [
      { eventName: 'Bought', payload: { market: MKT, recipient: W, yes: true, usdcIn: 3n } },
      { eventName: 'Bought', payload: null },
      { eventName: 'Bought', payload: { market: MKT, recipient: W, yes: true, usdcIn: 'abc' } },
    ]);
    expect(basis.YES?.spent).toBe(3n);
  });
});

import { buildPosition } from '@/lib/v2_1-portfolio';

describe('buildPosition', () => {
  const market = {
    marketId: `0x${'1'.repeat(64)}`, marketAddress: '0xcccccccccccccccccccccccccccccccccccccccc', question: 'Will BTC close above 100k?',
    marketState: 'OPEN', oracleState: 'NONE', outcome: null, closeTime: 10_000, tradingCutoff: 900, closedEarlyAt: null,
  };
  const buy = { eventName: 'Bought', payload: { market: market.marketAddress, recipient: W, yes: true, usdcIn: '4000000' } };
  it('returns null when the wallet holds nothing', () => {
    expect(buildPosition({ wallet: W, market, yes: 0n, no: 0n, reserves: null, disputeDeadline: null, events: [], nowSec: 1 })).toBeNull();
  });
  it('values an open position at the AMM price and reports profit against cost', () => {
    const row = buildPosition({ wallet: W, market, yes: 10_000_000n, no: 0n, reserves: { yes: 300n, no: 700n }, disputeDeadline: null, events: [buy], nowSec: 1 });
    expect(row?.stage).toBe('trading');
    expect(row?.yes).toEqual({ tokensRaw: '10000000', valueRaw: '7000000', costRaw: '4000000', pnlRaw: '3000000' });
    expect(row?.no).toBeNull();
    expect(row?.claim).toBeNull();
  });
  it('leaves value and profit empty when there is no price, and cost empty when no buy is recorded', () => {
    const row = buildPosition({ wallet: W, market, yes: 5n, no: 6n, reserves: null, disputeDeadline: null, events: [], nowSec: 1 });
    expect(row?.yes).toEqual({ tokensRaw: '5', valueRaw: null, costRaw: null, pnlRaw: null });
    expect(row?.no?.pnlRaw).toBeNull();
  });
  it('carries the dispute deadline for a proposed market and offers no claim', () => {
    const row = buildPosition({
      wallet: W, market: { ...market, marketState: 'CLOSED', oracleState: 'PROPOSED' }, yes: 5n, no: 0n,
      reserves: null, disputeDeadline: 12_345, events: [], nowSec: 11_000,
    });
    expect(row?.stage).toBe('proposed');
    expect(row?.disputeDeadline).toBe(12_345);
    expect(row?.claim).toBeNull();
  });
  it('offers a winning claim only on the winning side, never for losing tokens', () => {
    const won = buildPosition({ wallet: W, market: { ...market, marketState: 'RESOLVED', outcome: 'YES' }, yes: 8n, no: 2n, reserves: null, disputeDeadline: null, events: [], nowSec: 99_999 });
    expect(won?.claim).toEqual({ kind: 'winning', payoutRaw: '8', yesRaw: '0', noRaw: '0', amountRaw: '8' });
    expect(won?.yes?.valueRaw).toBe('8');
    expect(won?.no?.valueRaw).toBe('0');
    const lost = buildPosition({ wallet: W, market: { ...market, marketState: 'RESOLVED', outcome: 'YES' }, yes: 0n, no: 2n, reserves: null, disputeDeadline: null, events: [], nowSec: 99_999 });
    expect(lost?.claim).toBeNull();
  });
  it('offers a void claim with both balances', () => {
    const row = buildPosition({ wallet: W, market: { ...market, marketState: 'VOIDED' }, yes: 6n, no: 4n, reserves: { yes: 1n, no: 1n }, disputeDeadline: null, events: [], nowSec: 99_999 });
    expect(row?.claim).toEqual({ kind: 'voided', payoutRaw: '5', yesRaw: '6', noRaw: '4', amountRaw: '0' });
    expect(row?.yes?.valueRaw).toBeNull();
  });
});
