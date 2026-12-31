import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recoverTypedDataAddress, UserRejectedRequestError, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { cancelAllOnArc, cancelOnArc, cancelOrder, mergePairs, placeOrder, sendHeld } from '@/lib/exchange/orders';
import { CANCEL_TYPES, ORDER_TYPES, orderDomain, orderHash, readOrder, readRules } from '@/lib/exchange/types';
import { MARKET, orderJson } from './fixtures/exchange';

const T = 1_000_000n;
const account = privateKeyToAccount(`0x${'0'.repeat(61)}3e9`); // the number 1001: a test key of the shared examples
const rules = readRules({ chainId: 31337, exchange: `0x${'e5'.repeat(20)}`, usdc: `0x36${'0'.repeat(38)}`, minBuy: '1000000', maxBuysADay: '500000000', orderLimit: '100000000', maxOpenOrders: 20, launchFeeBps: 100, now: 1 });
const market = { id: MARKET, feeBps: 100, tradingEnds: 1_800_086_400 };
const wallet = (change: object = {}) => ({ wallet: account.address, epoch: '3', usdc: '100000000', approved: '0', needed: '0', boughtToday: '0', openOrders: 0, yes: '0', no: '0', yesOffered: '0', noOffered: '0', orders: [], ...change });

const site = vi.fn(); const approve = vi.fn(); const sign = vi.fn(); const receipt = vi.fn(); const simulate = vi.fn(); const code = vi.fn(); const steps: string[] = [];
const clients = {
  chain: { id: 31337 }, exchange: rules.exchange, usdc: rules.usdc, account: account.address, publicClient: { waitForTransactionReceipt: receipt, simulateContract: simulate, getCode: code },
  walletClient: { writeContract: approve, signTypedData: sign },
} as unknown as Parameters<typeof placeOrder>[0];
const place = (change: object = {}) => placeOrder(clients, { market, rules, side: { buy: true, yes: true }, tokens: 6n * T, cents: 40, onStep: (s) => steps.push(s), ...change });
const sent = () => JSON.parse(site.mock.calls.find(([path]) => path === '/api/exchange/orders')![1].body);
const rejected = () => new UserRejectedRequestError(new Error('no'));

beforeEach(() => {
  steps.length = 0; for (const f of [site, approve, sign, receipt, simulate, code]) f.mockReset();
  vi.stubGlobal('fetch', site);
  site.mockImplementation(async (path: string) => Response.json(path.includes('/wallets/') ? wallet() : { hash: orderJson().hash, order: orderJson() }));
  approve.mockResolvedValue('0x1'); receipt.mockResolvedValue({ status: 'success' }); code.mockResolvedValue('0x6001');
  sign.mockImplementation(({ account: _, ...typed }) => account.signTypedData(typed));
});
afterEach(() => vi.unstubAllGlobals());

describe('placing an order', () => {
  it('asks for exactly the USDC the orders can take, then for one signature over what is sent', async () => {
    site.mockImplementationOnce(async () => Response.json(wallet({ needed: '5000000' })));
    const { hash, order } = await place();
    expect(steps).toEqual(['checking', 'approving', 'confirming', 'signing', 'placing']);
    // The waiting orders, 6 tokens at 40 cents, 1% and 20 units of rounding.
    expect(approve.mock.calls[0][0]).toMatchObject({ address: rules.usdc, functionName: 'approve', args: [rules.exchange, 5_000_000n + 2_424_020n] });
    expect(order?.state).toBe('waiting');
    const { order: o, signature } = sent();
    expect(o).toMatchObject({ wallet: account.address, marketId: MARKET, buy: true, yes: true, priceCents: 40, amount: '6000000', maxFeeBps: 100, expiry: 1_800_086_400, epoch: '3' });
    const message = { ...o, amount: BigInt(o.amount), expiry: BigInt(o.expiry), epoch: BigInt(o.epoch), salt: BigInt(o.salt) };
    expect(hash).toBe(orderHash(message));
    expect(await recoverTypedDataAddress({ domain: orderDomain(rules), types: ORDER_TYPES, primaryType: 'Order', message, signature })).toBe(account.address);
  });

  it('asks for no permission when there is enough, or when it is a sale', async () => {
    site.mockImplementationOnce(async () => Response.json(wallet({ approved: '2424020' })));
    await place();
    await place({ side: { buy: false, yes: true } });
    expect(approve).not.toHaveBeenCalled();
    // Two equal orders are different orders.
    const salts = site.mock.calls.filter(([path]) => path === '/api/exchange/orders').map(([, init]) => JSON.parse(init.body).order.salt);
    expect(new Set(salts).size).toBe(2);
  });

  it('sends nothing after a refusal, and says which one it was', async () => {
    const nothingSent = () => expect(site.mock.calls.some(([path]) => path === '/api/exchange/orders')).toBe(false);
    approve.mockRejectedValueOnce(rejected());
    await expect(place()).rejects.toThrow('You did not give the USDC permission. No order was placed.');
    expect(sign).not.toHaveBeenCalled(); nothingSent();
    sign.mockRejectedValueOnce(Object.assign(new Error('x'), { cause: { code: 4001 } }));
    await expect(place()).rejects.toThrow(/You did not sign the order, so nothing was placed\. The USDC permission stays/);
    nothingSent();
    receipt.mockResolvedValueOnce({ status: 'reverted' });
    await expect(place()).rejects.toThrow('did not go through');
    site.mockImplementationOnce(async () => Response.json(wallet({ usdc: '2000000' })));
    await expect(place()).rejects.toThrow('does not have enough USDC');
    nothingSent();
  });

  it('signs nothing for another network, or while the contract of the real network is not known', async () => {
    const other = `0x${'9'.repeat(40)}` as const;
    // The site says which chain, which exchange and which USDC. A server that names another one is refused.
    for (const change of [{ chainId: 5042 }, { exchange: other }, { usdc: other }]) await expect(place({ rules: { ...rules, ...change } })).rejects.toThrow('Nothing was signed');
    await expect(placeOrder({ ...clients, exchange: null }, { market, rules, side: { buy: true, yes: true }, tokens: 6n * T, cents: 40, onStep: () => {} })).rejects.toThrow('Nothing was signed');
    expect(site).not.toHaveBeenCalled(); expect(sign).not.toHaveBeenCalled();
  });

  it('never takes another transaction for its own, when the wallet cancelled or replaced it', async () => {
    // viem gives the receipt of the other one, which went through.
    const instead = (reason: string) => receipt.mockImplementationOnce(async ({ onReplaced }) => { onReplaced?.({ reason }); return { status: 'success', transactionHash: '0x2' }; });
    for (const reason of ['cancelled', 'replaced']) {
      instead(reason); await expect(cancelAllOnArc(clients)).rejects.toThrow('Your wallet sent something else in its place, so this did not happen.');
      instead(reason); await expect(place()).rejects.toThrow('Your wallet sent something else in its place, so this did not happen. No order was placed.');
    }
    expect(sign).not.toHaveBeenCalled();
    // The same call at a higher fee is the same call.
    instead('repriced'); await expect(cancelAllOnArc(clients)).resolves.toMatch(/is cancelled on Arc/);
  });

  it('turns pairs of YES and NO back into USDC on Arc, without our server', async () => {
    expect(await mergePairs(clients, MARKET, 5n * T)).toBe('5.00 USDC went to your wallet for 5.00 YES and 5.00 NO.');
    expect(simulate.mock.calls[0][0]).toMatchObject({ address: rules.exchange, functionName: 'merge', args: [MARKET, 5n * T], account: account.address });
    expect(approve).toHaveBeenCalledTimes(1); expect(site).not.toHaveBeenCalled();
    simulate.mockRejectedValueOnce(new Error('WrongStatus')); await expect(mergePairs(clients, MARKET, 5n * T)).rejects.toThrow(/already final, or you no longer hold/);
    approve.mockRejectedValueOnce(rejected()); await expect(mergePairs(clients, MARKET, 5n * T)).rejects.toThrow('You did not confirm it in your wallet, so nothing changed.');
  });

  it('tells a wallet that is not invited so, and what became of its USDC permission', async () => {
    const refuse = () => site.mockImplementation(async (path: string) => (path.includes('/wallets/') ? Response.json(wallet()) : Response.json({ error: 'not_invited' }, { status: 403 })));
    refuse();
    const said = await place().catch((e) => e.message);
    expect(said).toBe('Trading is open to invited wallets only for now, and this wallet is not one of them. No order was placed. The USDC permission you just gave stays until you use or change it.');
    // A sale needs no permission, so there is none to speak of.
    const sale = await place({ side: { buy: false, yes: true } }).catch((e) => e.message);
    expect(sale).toBe('Trading is open to invited wallets only for now, and this wallet is not one of them. No order was placed.');
    // It is an answer, so nobody asks whether the order arrived.
    expect(site.mock.calls.some(([path]) => /\/orders\/0x/.test(path))).toBe(false);
  });

  it('passes on why the exchange refused', async () => {
    site.mockImplementation(async (path: string) => (path.includes('/wallets/') ? Response.json(wallet()) : Response.json({ error: 'day_limit' }, { status: 422 })));
    await expect(place()).rejects.toThrow('the limit for buys in 24 hours');
  });

  it('looks for the order before it says anything when the answer got lost', async () => {
    let known = true;
    site.mockImplementation(async (path: string) => {
      if (path.includes('/wallets/')) return Response.json(wallet());
      if (path === '/api/exchange/orders') throw new TypeError('Failed to fetch');
      return known ? Response.json(orderJson()) : Response.json({ error: 'exchange_unavailable' }, { status: 503 });
    });
    expect((await place()).order?.state).toBe('waiting');
    known = false;
    await expect(place()).rejects.toThrow('not known whether your order was placed');
  });
});

describe('cancelling', () => {
  const hash = `0x${'cd'.repeat(32)}` as Hex;
  it('signs the hash and tells the two answers apart', async () => {
    for (const [result, text] of [['cancelled', 'Your order is cancelled.'], ['match_under_way', 'already on its way'], ['filled', 'already filled'], ['expired', 'already closed']]) {
      site.mockImplementationOnce(async () => Response.json({ result }));
      expect(await cancelOrder(clients, hash)).toContain(text);
    }
    const [path, init] = site.mock.calls[0];
    expect(path).toBe(`/api/exchange/orders/${hash}/cancel`);
    expect(await recoverTypedDataAddress({ domain: orderDomain(rules), types: CANCEL_TYPES, primaryType: 'Cancel', message: { orderHash: hash }, signature: JSON.parse(init.body).signature })).toBe(account.address);
  });
  it('keeps the order when the wallet refuses', async () => {
    sign.mockRejectedValueOnce(rejected());
    await expect(cancelOrder(clients, hash)).rejects.toThrow('your order still waits');
    expect(site).not.toHaveBeenCalled();
  });
});

describe('without our server', () => {
  const signed = { wallet: account.address, marketId: MARKET, buy: true, yes: true, priceCents: 40, amount: 10n * T, maxFeeBps: 100, expiry: 1_800_086_400n, epoch: 3n, salt: 7n };
  const order = readOrder({ ...orderJson(), wallet: account.address, epoch: '3', hash: orderHash(signed) });
  const answer = (state: string, filled = '0') => site.mockImplementation(async () => Response.json({ ...orderJson(), wallet: account.address, epoch: '3', hash: order.hash, state, reason: state === 'closed' ? 'cancelled' : null, filled }));

  it('cancels one order with exactly the terms that were signed, and waits for Arc', async () => {
    answer('closed');
    expect(await cancelOnArc(clients, order)).toBe('Your order is cancelled on Arc.');
    expect(approve.mock.calls[0][0]).toMatchObject({ address: rules.exchange, functionName: 'cancelOrder', args: [signed] });
    expect(sign).not.toHaveBeenCalled();
    answer('closed', '4000000');
    expect(await cancelOnArc(clients, order)).toContain('What was matched before stays');
    answer('done', '10000000');
    expect(await cancelOnArc(clients, order)).toContain('already filled');
    // It is cancelled whether our server answers or not.
    site.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await cancelOnArc(clients, order)).toBe('Your order is cancelled on Arc.');
  });

  it('cancels everything, and sends a held payment to its own wallet', async () => {
    expect(await cancelAllOnArc(clients)).toContain('Every order you signed until now is cancelled');
    expect(approve.mock.calls[0][0]).toMatchObject({ address: rules.exchange, functionName: 'cancelAllOrders', args: [] });
    expect(await sendHeld(clients)).toContain('sent to your wallet');
    expect(approve.mock.calls[1][0]).toMatchObject({ functionName: 'sendUnpaid', args: [account.address] });
    expect(site).not.toHaveBeenCalled();
  });

  it('opens the wallet only for an order that is this one, on this network, and that Arc would take', async () => {
    await expect(cancelOnArc(clients, { ...order, salt: 8n })).rejects.toThrow('could not be checked');
    await expect(cancelOnArc(clients, { ...order, wallet: rules.exchange })).rejects.toThrow('could not be checked');
    for (const act of [cancelAllOnArc, sendHeld]) await expect(act({ ...clients, exchange: null })).rejects.toThrow('not open yet');
    await expect(cancelOnArc({ ...clients, exchange: null }, order)).rejects.toThrow('not open yet');
    await expect(cancelOrder({ ...clients, exchange: null }, order.hash)).rejects.toThrow('not open yet');
    // An address without a contract takes everything and does nothing: that must never read "cancelled".
    code.mockResolvedValueOnce(undefined);
    await expect(cancelAllOnArc(clients)).rejects.toThrow('no exchange at its address');
    simulate.mockRejectedValueOnce(new Error('execution reverted'));
    await expect(sendHeld(clients)).rejects.toThrow('USDC still refuses');
    expect(approve).not.toHaveBeenCalled();
  });

  it('never says cancelled when it is not known', async () => {
    approve.mockRejectedValueOnce(rejected());
    await expect(cancelAllOnArc(clients)).rejects.toThrow('You did not confirm');
    approve.mockResolvedValue('0x1');
    receipt.mockResolvedValueOnce({ status: 'reverted' });
    await expect(cancelAllOnArc(clients)).rejects.toThrow('did not go through');
    receipt.mockRejectedValueOnce(new Error('timeout'));
    await expect(cancelAllOnArc(clients)).rejects.toThrow('not known yet');
  });
});
