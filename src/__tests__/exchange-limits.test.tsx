import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import NoUsdcHint from '@/components/exchange/NoUsdcHint';
import RealMoneyNote from '@/components/exchange/RealMoneyNote';
import WaitingOrders from '@/components/exchange/WaitingOrders';
import { limitNote, readLimits, roomLeft, type LimitsNow } from '@/lib/exchange/limits';
import { exchangeMessage } from '@/lib/exchange/messages';
import { readOrder } from '@/lib/exchange/types';
import { orderResult } from '@/lib/exchange/words';
import { orderJson } from './fixtures/exchange';

const U = 1_000_000n;
const limits = (over: Partial<LimitsNow> = {}): LimitsNow => ({ order: 10n * U, market: 25n * U, total: 50n * U, totalLocked: 0n, ...over });

describe('what the contract still has room for', () => {
  it('is the smaller of the two: this market, and all markets', () => {
    expect(roomLeft(limits(), 0n)).toEqual({ left: 25n * U, full: 'market' });
    expect(roomLeft(limits({ totalLocked: 40n * U }), 5n * U)).toEqual({ left: 10n * U, full: 'total' });
    // Lowered limits can be below what is already there.
    expect(roomLeft(limits({ market: 5n * U, totalLocked: 9n * U }), 9n * U).left).toBe(0n);
  });

  it('is read from the contract, both numbers', async () => {
    const readContract = vi.fn(async ({ functionName }: { functionName: string }) => (functionName === 'limits' ? [10n * U, 25n * U, 50n * U] : 7n * U));
    expect(await readLimits({ readContract } as never, '0x455C493621c1e1F787Ff966cC77b13bB052067a4')).toEqual(limits({ totalLocked: 7n * U }));
  });
});

describe('the sentence before an order is signed', () => {
  const buy = (tokens: bigint, now: LimitsNow, locked: bigint) => limitNote({ buy: true, tokens, limits: now, locked, unit: 'USDC' });

  it('says nothing while the order fits, and never for a sale', () => {
    expect(buy(20n * U, limits(), 5n * U)).toBeNull();
    expect(limitNote({ buy: false, tokens: 20n * U, limits: limits(), locked: 25n * U, unit: 'USDC' })).toBeNull();
    expect(limitNote({ buy: true, tokens: 20n * U, limits: null, locked: 25n * U, unit: 'USDC' })).toBeNull();
  });

  it('a full market: what is full, what still works, and where the USDC is', () => {
    const said = buy(5n * U, limits({ totalLocked: 25n * U }), 25n * U)!;
    expect(said).toContain('This market is full');
    expect(said).toContain('25.00 USDC');
    expect(said).toMatch(/somebody who sells/);
    expect(said).toMatch(/your USDC stays in your wallet/i);
  });

  it('all markets full', () => {
    const said = buy(5n * U, limits({ totalLocked: 50n * U }), 0n)!;
    expect(said).toContain('All markets together are full');
    expect(said).toContain('50.00 USDC');
  });

  it('only a part fits', () => {
    const said = buy(20n * U, limits({ totalLocked: 22n * U }), 22n * U)!;
    expect(said).toContain('3.00 USDC');
    expect(said).toMatch(/part of your order may wait/);
  });

  it('less than one step of an order is full too', () => {
    expect(buy(5n * U, limits({ totalLocked: 25n * U - 1n }), 25n * U - 1n)).toContain('This market is full');
  });
});

describe('an order that waits because of a limit', () => {
  it('says so instead of promising that somebody only has to come', () => {
    const order = readOrder(orderJson());
    const full = orderResult(order, 'USDC', 'This market is full: it holds 25.00 USDC.');
    expect(full.title).toBe('Waiting, because a limit is reached');
    expect(full.text).toContain('This market is full');
    expect(full.text).toContain('You can cancel it on this page.');
    expect(orderResult(order, 'USDC').title).toBe('Waiting for someone to take the other side');
  });
});

describe('the list of waiting orders in a full market', () => {
  const book = { bids: [{ cents: 50, amount: 3n * U }], asks: [{ cents: 50, amount: 3n * U }] };
  const shown = (full: boolean) => renderToStaticMarkup(<WaitingOrders book={book} full={full} />).replace(/<[^>]+>/g, ' ');
  it('does not promise that they can be bought', () => {
    expect(shown(false)).toContain('You can buy now');
    expect(shown(true)).not.toContain('You can buy now');
    expect(shown(true)).toContain('Waiting orders');
  });
  it('and not in a market where nobody waits', () => {
    const empty = renderToStaticMarkup(<WaitingOrders book={{ bids: [], asks: [] }} />);
    expect(empty).toContain('Nobody waits');
    expect(empty).not.toContain('You can buy now');
  });
});

describe('a wallet without USDC', () => {
  const hint = (usdc: bigint, local = false) => renderToStaticMarkup(<NoUsdcHint usdc={usdc} least={1n * U} local={local} />);
  it('is told where USDC on Arc comes from, and one that can buy is not', () => {
    expect(hint(0n)).toContain('href="/docs/usdc#real-usdc-on-arc-mainnet"');
    expect(hint(999_999n)).toContain('How to get it');
    expect(hint(1n * U)).toBe('');
    expect(hint(0n, true)).toBe('');
  });
});

describe('the words beside every trade with real USDC', () => {
  const words = (now: LimitsNow | null, local = false) => renderToStaticMarkup(<RealMoneyNote limits={now} local={local} />).replace(/<[^>]+>/g, '');

  it('real money, new, not audited, and the three limits', () => {
    const said = words(limits());
    expect(said).toMatch(/real USDC/i);
    expect(said).toMatch(/new/);
    expect(said).toContain('no outside firm has audited it');
    expect(said).toContain('10 USDC for one order, 25 USDC in this market and 50 USDC in all markets');
  });

  it('gives lowered limits as they are now, and the ones from the start when they cannot be read', () => {
    expect(words(limits({ order: 5n * U, market: 5n * U }))).toContain('5 USDC for one order, 5 USDC in this market and 50 USDC in all markets');
    expect(words(null)).toContain('50 USDC for one order, 100 USDC in this market and 250 USDC in all markets');
  });

  it('a local copy never claims real money', () => {
    expect(words(limits(), true)).not.toMatch(/real USDC, and/i);
    expect(words(limits(), true)).toContain('test USDC');
  });
});

it('the server\'s refusals about limits are sentences with a way out', () => {
  expect(exchangeMessage('too_large')).toMatch(/smaller/);
  expect(exchangeMessage('day_limit')).toMatch(/Selling still works/);
  // The site is open for everybody. If the server is not, the sentence must not sound like a private trial.
  expect(exchangeMessage('not_invited')).not.toMatch(/invited/);
});
