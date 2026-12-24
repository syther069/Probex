import { describe, expect, it } from 'vitest';
import {
  TRADE_DEADLINE_SECONDS,
  receiveAuthorizationTypedData,
  routerBuyArgs,
  routerSellArgs,
  tradingStatus,
} from '@/lib/v2_1-trade';
import { friendlyError } from '@/lib/v2-trade-ui';

const MARKET = `0x${'1'.repeat(40)}` as const;
const USER = `0x${'2'.repeat(40)}` as const;
const ROUTER = `0x${'3'.repeat(40)}` as const;
const NOW = 1_800_000_000;

describe('router call arguments: deadline and slippage on every trade', () => {
  it('buy: minOut is the quote less 2.5%, deadline now + 10 min', () => {
    expect(routerBuyArgs({ market: MARKET, buyYes: true, usdcIn: 20_000_000n, quotedOut: 36_000_000n, recipient: USER, nowSec: NOW }))
      .toEqual([MARKET, true, 20_000_000n, 35_100_000n, BigInt(NOW + TRADE_DEADLINE_SECONDS), USER]);
    expect(TRADE_DEADLINE_SECONDS).toBe(600);
  });

  it('sell: minUsdcOut is the smaller of kept and swapped, less 2.5%', () => {
    expect(routerSellArgs({ market: MARKET, isYes: true, tokensIn: 30_000_000n, swapIn: 12_000_000n, quotedSwapOut: 19_000_000n, recipient: USER, nowSec: NOW }))
      .toEqual([MARKET, true, 30_000_000n, 12_000_000n, 17_550_000n, BigInt(NOW + 600), USER]);
  });
});

describe('EIP-3009 typed data for Arc USDC', () => {
  it('uses the USDC domain (name USDC, version 2) and the router as payee', () => {
    const td = receiveAuthorizationTypedData({ from: USER, router: ROUTER, value: 20_000_000n, chainId: 5042002, nowSec: NOW, nonce: `0x${'ab'.repeat(32)}` });
    expect(td.domain).toEqual({ name: 'USDC', version: '2', chainId: 5042002, verifyingContract: '0x3600000000000000000000000000000000000000' });
    expect(td.primaryType).toBe('ReceiveWithAuthorization');
    expect(td.message).toEqual({ from: USER, to: ROUTER, value: 20_000_000n, validAfter: 0n, validBefore: BigInt(NOW + 600), nonce: `0x${'ab'.repeat(32)}` });
    expect(td.types.ReceiveWithAuthorization.map((f) => f.name)).toEqual(['from', 'to', 'value', 'validAfter', 'validBefore', 'nonce']);
  });
});

describe('tradingStatus', () => {
  const close = NOW + 3_600;
  it('open before the cutoff, with the cutoff time', () => {
    const s = tradingStatus({ closeTime: close, tradingCutoff: 900, closedEarlyAt: null, nowSec: NOW });
    expect(s.open).toBe(true);
    expect(s.text).toMatch(/^Trading closes at \d{2}:\d{2} UTC$/);
  });
  it('closed from the cutoff on', () => {
    const s = tradingStatus({ closeTime: close, tradingCutoff: 900, closedEarlyAt: null, nowSec: close - 900 });
    expect(s.open).toBe(false);
    expect(s.text).toMatch(/^Trading closed at \d{2}:\d{2} UTC/);
  });
  it('closed early, for a mirrored market or a published event result', () => {
    const s = tradingStatus({ closeTime: close, tradingCutoff: 3_600, closedEarlyAt: NOW - 10, nowSec: NOW });
    expect(s.open).toBe(false);
    expect(s.text).toMatch(/closed early/i);
    expect(s.text).not.toMatch(/source market/i);
  });
});

describe('friendlyError for V2.1 contract errors', () => {
  it('explains an expired trade and a closed trading window', () => {
    expect(friendlyError(new Error('execution reverted: Expired()'))).toMatch(/expired/i);
    expect(friendlyError(new Error('execution reverted: TradingClosed()'))).toMatch(/trading .*closed/i);
  });
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TradingWindowNote } from '@/components/markets/DetailTradeSummary';

describe('TradingWindowNote (V2.1 market page)', () => {
  it('renders the trading window text, and nothing for V2 markets', () => {
    const out = renderToStaticMarkup(createElement(TradingWindowNote, { status: { open: false, text: 'Trading closed at 12:00 UTC, before the market closes.' } }));
    expect(out).toContain('Trading closed at 12:00 UTC');
    expect(renderToStaticMarkup(createElement(TradingWindowNote, { status: null }))).toBe('');
  });
});
