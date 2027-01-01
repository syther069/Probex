import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ place: vi.fn(), signer: vi.fn(), context: vi.fn(), ask: vi.fn() }));
vi.mock('@/lib/exchange/orders', async (original) => ({ ...(await original<object>()), placeOrder: h.place }));
vi.mock('@/lib/exchange/console', async (original) => ({ ...(await original<object>()), checkSigner: h.signer }));
vi.mock('@/lib/market-context', () => ({ loadMarketContext: h.context }));
vi.mock('@/lib/exchange/server', async (original) => ({ ...(await original<object>()), askExchange: h.ask }));
import { POST } from '@/app/api/support/route';
import { deskMessage, linksIn, readActivity, readCopied, readMessages, readPlan } from '@/lib/exchange/desk';
import { fundMarket } from '@/lib/exchange/fund';
import { idInLink, testnetMarket } from '@/lib/exchange/testnet-market';
import { ExchangeUnavailable } from '@/lib/exchange/server';
import { draftFrom, draftProblems } from '@/lib/exchange/listing';

const ID = `0x${'ab'.repeat(32)}`; const W = `0x${'A1'.repeat(20)}`; const O = `0x${'b2'.repeat(20)}`;
const plan = { orders: [{ yes: true, priceCents: 48, amount: '10000000' }, { yes: false, priceCents: 48, amount: '10000000' }], yesCents: 48, noCents: 48, tokens: '10000000', cost: '9600000', need: '9696040', room: '25000000', moreThanFits: false };
beforeEach(() => { for (const f of Object.values(h)) f.mockReset(); });

describe('funding a market', () => {
  const go = (p = readPlan(plan)) => fundMarket({} as never, { market: {} as never, rules: {} as never, plan: p, onStep: () => {} });
  it('asks for the role first, gives one permission for all orders, and then places each', async () => {
    h.place.mockResolvedValue({ hash: ID });
    expect(await go()).toEqual({ placed: [ID, ID], of: 2, problem: null });
    expect(h.signer).toHaveBeenCalledWith({}, 'PROPOSER');
    expect(h.place.mock.calls.map(([, o]) => [o.side, o.cents, o.tokens, o.allowFor])).toEqual([[{ buy: true, yes: true }, 48, 10_000_000n, 9_696_040n], [{ buy: true, yes: false }, 48, 10_000_000n, undefined]]);
  });
  it('places nothing for another wallet, or for prices that would meet each other', async () => {
    h.signer.mockRejectedValueOnce(new Error('no role')); await expect(go()).rejects.toThrow('no role');
    await expect(go({ ...readPlan(plan), yesCents: 52 })).rejects.toThrow('do not fit together');
    await expect(go({ ...readPlan(plan), orders: [{ yes: true, priceCents: 90, amount: 1n }] })).rejects.toThrow('do not fit together');
    expect(h.place).not.toHaveBeenCalled();
  });
  it('says how far it came when a later order fails, and fails as a whole when the first does', async () => {
    const stop = new Error('not signed');
    h.place.mockResolvedValueOnce({ hash: ID }).mockRejectedValueOnce(stop); expect(await go()).toEqual({ placed: [ID], of: 2, problem: stop });
    h.place.mockRejectedValueOnce(stop); await expect(go()).rejects.toBe(stop);
  });
});

describe('a testnet market by its link', () => {
  it('finds the id in a link of any host and refuses everything else', () => {
    for (const good of [ID, `https://theprobex.xyz/market/${ID}?network=testnet`, `http://localhost:3000/market/${ID.replace('ab', 'AB')}/`]) expect(idInLink(good)).toBe(ID);
    expect(idInLink(`https://theprobex.xyz/market/${ID}?network=mainnet`)).toBe('mainnet_link');
    for (const bad of ['', 'x', 'https://theprobex.xyz/markets', `https://theprobex.xyz/market/${ID}1`, `https://a.b/c/market/${ID}`, 7, null, 'x'.repeat(3_000)]) expect(idInLink(bad)).toBe('no_link');
    expect(linksIn(` a\nb, a\n\n c `)).toEqual(['a', 'b', 'c']);
  });
  it('hands over what testnet has and leaves the rest empty', async () => {
    h.context.mockResolvedValueOnce({ category: 'SPORTS', question: 'Q?', rules: 'R', sourceName: null, sourceUrl: null, ifUnclear: null, tradingCutoff: 5, closesAt: 9 });
    expect(await testnetMarket(ID)).toEqual({ market: { category: 'SPORTS', question: 'Q?', rule: 'R', ifUnclear: '', sourceName: '', sourceUrl: '', tradingEnds: 5, closeTime: 9 } });
    h.context.mockResolvedValueOnce(null); expect(await testnetMarket(ID)).toEqual({ error: 'not_on_testnet' });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.context.mockRejectedValueOnce(new Error('postgres://secret')); expect(await testnetMarket(ID)).toEqual({ error: 'testnet_unavailable' });
    expect(JSON.stringify(quiet.mock.calls)).not.toContain('secret'); quiet.mockRestore();
  });
  it('becomes a form that the checks of the console take', () => {
    const close = 1_800_000_000;
    const c = readCopied({ market: { category: 'sports', question: 'Q?', rule: 'R', ifUnclear: 'U', sourceName: 'S', sourceUrl: 'https://s.example', tradingEnds: close - 3_600, closeTime: close, cancelTime: close + 4 * 86_400, disputeWindow: 86_400, bond: '50000000' }, missing: [], ended: false, ready: true });
    const draft = draftFrom(c.form)!;
    expect([draft.closeTime, draft.tradingEnds, draft.cancelTime, draft.disputeWindow, draft.bond]).toEqual([close, close - 3_600, close + 345_600, 86_400, 50_000_000n]);
    expect(draftProblems(draft, close - 90_000)).toEqual([]);
  });
});

describe('what the server says', () => {
  it('is read with every wallet in one way of writing, and refused when something is off', () => {
    const line = { kind: 'matched', at: 5, tx: ID, market: ID, wallet: W, other: O, buys: true, yes: false, cents: 40, tokens: '1', usdc: '2', fee: '0', outcome: null };
    const a = { wallets: [{ wallet: W, firstAt: 1, lastAt: 2, orders: 1, waiting: 0, matches: 1, bought: '1', sold: '0', fees: '0', paidOut: '0' }], orders: [], lines: [line], allOrders: true, allEvents: true, known: true, now: 9 };
    const read = readActivity(a); expect([read.wallets[0].wallet, read.lines[0].wallet]).toEqual([W.toLowerCase(), W.toLowerCase()]);
    expect(() => readActivity({ ...a, lines: [{ ...line, kind: 'other' }] })).toThrow(); expect(() => readPlan({ ...plan, need: 5 })).toThrow();
    expect(readMessages({ messages: [] })).toEqual([]);
  });
  it('has a sentence for each code and never shows the code', () => {
    expect(deskMessage('not_proposer')).toContain('PROPOSER'); for (const odd of ['toString', 'x_y', null]) expect(deskMessage(odd)).toContain('Nothing changed');
  });
});

describe('a message of the Support page', () => {
  let ip = 0;
  const send = (body: unknown, origin = 'https://probex.test', from = `10.0.0.${++ip}`) => POST(new Request('https://probex.test/api/support', { method: 'POST', headers: { origin, host: 'probex.test', 'x-real-ip': from }, body: typeof body === 'string' ? body : JSON.stringify(body) }));
  const good = { kind: 'idea', network: 'mainnet', message: 'More markets please', contact: '', wallet: '', link: '' };
  it('goes to the exchange server with the known fields only', async () => {
    h.ask.mockResolvedValue({ status: 201, json: { kept: true } });
    expect((await send({ ...good, done: true, id: 4 })).status).toBe(201);
    expect(h.ask).toHaveBeenCalledExactlyOnceWith('support', JSON.stringify(good));
  });
  it('is refused from another site, when it is no message, and after a few in a row', async () => {
    h.ask.mockResolvedValue({ status: 201, json: {} });
    for (const r of [await send(good, 'https://evil.test'), await send('x'), await send('[1]')]) expect(r.status).toBe(400);
    expect((await send({ ...good, message: 'x'.repeat(30_000) })).status).toBe(413);
    expect((await send({ ...good, website: 'spam' })).status).toBe(201); expect(h.ask).not.toHaveBeenCalled();
    const all = []; for (let i = 0; i < 6; i++) all.push((await send(good, undefined, '10.9.9.9')).status);
    expect(all).toEqual([201, 201, 201, 201, 201, 429]);
  });
  it('says what to change, and is never called sent when it was not kept', async () => {
    h.ask.mockResolvedValueOnce({ status: 422, json: { error: 'message_too_short' } }); const r = await send(good); expect([r.status, await r.json()]).toEqual([422, { error: 'message_too_short' }]);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const bad of [() => h.ask.mockResolvedValueOnce({ status: 503, json: { error: 'store_unavailable' } }), () => h.ask.mockRejectedValueOnce(new ExchangeUnavailable('closed'))]) {
      bad(); const answer = await send(good); expect([answer.status, await answer.json()]).toEqual([503, { error: 'unavailable' }]);
    }
    expect(JSON.stringify(quiet.mock.calls)).not.toContain('More markets'); quiet.mockRestore();
  });
});
