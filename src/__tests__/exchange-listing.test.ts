import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { recoverTypedDataAddress, UserRejectedRequestError } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { addMarket, CATEGORIES, draftFrom, draftProblems, earliestCancel, hideMarket, LIST_TYPES, marketOf, type Draft } from '@/lib/exchange/listing';
import { marketId, orderDomain, readHealth, readRules } from '@/lib/exchange/types';
import { MARKET, marketJson } from './fixtures/exchange';

/** The owner's request to add or hide a market: what is checked, what is signed, and what is said when nothing is known. */
const { terms, market } = JSON.parse(readFileSync('test/exchange/examples.json', 'utf8'));
const DAY = 86_400; const NOW = 1_800_000_000;
const owner = privateKeyToAccount(`0x${'0'.repeat(61)}3e9`); // a test key of the shared examples
const EXCHANGE = `0x${'e5'.repeat(20)}` as const; const USDC = `0x36${'0'.repeat(38)}` as const;
const rules = readRules({ chainId: 31337, exchange: EXCHANGE, usdc: USDC, minBuy: '1000000', maxBuysADay: '500000000', orderLimit: '100000000', maxOpenOrders: 20, launchFeeBps: 100, now: NOW });
const J = marketJson() as Record<string, never>;
const draft: Draft = {
  category: terms.category, question: terms.question, rule: terms.rule, ifUnclear: terms.ifUnclear, sourceName: terms.sourceName, sourceUrl: terms.sourceUrl,
  tradingEnds: J.tradingEnds, closeTime: J.closeTime, cancelTime: J.cancelTime, disputeWindow: J.disputeWindow, bond: 50_000_000n,
};
const sign = vi.fn(); const post = vi.fn(); const site = vi.fn(); const role = vi.fn();
const clients = {
  chain: { id: 31337, name: 'Arc' }, exchange: EXCHANGE, usdc: USDC, account: owner.address,
  publicClient: { getChainId: async () => 31337, getCode: async () => '0x6001', readContract: role, getBlock: async () => ({ timestamp: BigInt(NOW), number: 1n }) },
  walletClient: { getChainId: async () => 31337, signTypedData: sign },
} as unknown as Parameters<typeof addMarket>[0];
const add = (over: Partial<Draft> = {}) => addMarket(clients, { draft: { ...draft, ...over }, rules, post });

beforeEach(() => {
  for (const f of [sign, post, site, role]) f.mockReset();
  vi.stubGlobal('fetch', site); site.mockRejectedValue(new Error('off')); role.mockResolvedValue(true);
  sign.mockImplementation(({ account: _account, ...typed }) => owner.signTypedData(typed));
  post.mockResolvedValue({ status: 201, json: { id: MARKET, market: marketJson() } });
});

it('the health of an older server says nothing about requests and wallets', () => {
  const old = { chainId: 1, exchange: EXCHANGE, operator: USDC, historyAge: null };
  expect(readHealth(old)).toMatchObject({ marketRequests: false, tradingWallets: undefined });
  expect(readHealth({ ...old, marketRequests: true, tradingWallets: null })).toMatchObject({ marketRequests: true, tradingWallets: null });
  expect(readHealth({ ...old, tradingWallets: 3 }).tradingWallets).toBe(3); expect(() => readHealth({ ...old, tradingWallets: 'all' })).toThrow();
});

describe('a new market', () => {
  it('has the id the contract and the server work out', () => {
    expect(marketOf(draft, 100)).toMatchObject({ id: MARKET, termsText: terms.text, termsHash: terms.hash });
    // The shared example of the contract, the server and this site.
    expect(marketId({ ...market, bond: BigInt(market.bond) })).toBe(market.id);
  });
  it('is refused here for the same reasons as on the server', () => {
    const problem = (over: Partial<Draft>) => draftProblems({ ...draft, ...over }, NOW).map((p) => p.field);
    expect(problem({})).toEqual([]);
    const cases: [Partial<Draft>, string][] = [
      [{ category: 'weather' }, 'category'], [{ question: '' }, 'question'], [{ question: ' x' }, 'question'], [{ question: 'ä'.repeat(301) }, 'question'], [{ rule: 'x'.repeat(2_001) }, 'rule'],
      [{ rule: 'a\nb' }, 'rule'], [{ rule: 'a\u2028b' }, 'rule'], [{ ifUnclear: 'x'.repeat(1_001) }, 'ifUnclear'], [{ sourceName: 'x'.repeat(101) }, 'sourceName'],
      [{ sourceUrl: 'http://a.example' }, 'sourceUrl'], [{ sourceUrl: 'https://a.example/a b' }, 'sourceUrl'], [{ sourceUrl: `https://${'x'.repeat(500)}` }, 'sourceUrl'],
      [{ tradingEnds: NOW }, 'tradingEnds'], [{ tradingEnds: draft.closeTime + 1 }, 'tradingEnds'], [{ closeTime: NOW + 366 * DAY + 1, cancelTime: NOW + 380 * DAY }, 'closeTime'],
      [{ disputeWindow: DAY - 1 }, 'disputeWindow'], [{ disputeWindow: 7 * DAY + 1, cancelTime: draft.closeTime + 20 * DAY }, 'disputeWindow'],
      [{ cancelTime: draft.closeTime + 4 * DAY - 1 }, 'cancelTime'], [{ cancelTime: draft.closeTime + 30 * DAY + 1 }, 'cancelTime'], [{ bond: 24_999_999n }, 'bond'], [{ bond: 500_000_001n }, 'bond'],
    ];
    for (const [over, field] of cases) expect(problem(over), JSON.stringify(over, (_, v) => (typeof v === 'bigint' ? String(v) : v))).toEqual([field]);
    // The limits themselves are allowed. A letter counts as one, whatever it needs in bytes.
    for (const over of [{ question: '😀'.repeat(300) }, { cancelTime: earliestCancel(draft.closeTime, DAY) }, { cancelTime: draft.closeTime + 30 * DAY }, { tradingEnds: draft.closeTime }, { bond: 25_000_000n }]) expect(problem(over)).toEqual([]);
    expect(CATEGORIES).toHaveLength(6);
  });
  it('is read from the form in UTC, with every text on one line', () => {
    const form = { category: 'economics', question: '  Will it\r\n rain? ', rule: 'YES if it rains.\n\nNO if not.', ifUnclear: 'x', sourceName: 'y', sourceUrl: ' https://a.example ', tradingEnds: '', closeTime: '2027-01-15T08:00', cancelTime: '', disputeDays: '2', bond: '50' };
    const close = Date.UTC(2027, 0, 15, 8) / 1000;
    expect(draftFrom(form)).toEqual({ category: 'economics', question: 'Will it rain?', rule: 'YES if it rains. NO if not.', ifUnclear: 'x', sourceName: 'y', sourceUrl: 'https://a.example',
      // Left empty: trading ends at the close, and the cancel time is the earliest there can be.
      tradingEnds: close, closeTime: close, cancelTime: close + 5 * DAY, disputeWindow: 2 * DAY, bond: 50_000_000n });
    expect(draftFrom({ ...form, closeTime: '' })).toBeNull(); expect(draftFrom({ ...form, bond: 'x' })).toBeNull();
  });
});

it('the signed types are the ones of the server, field for field', () => {
  // Written out from `sol!` in mainnet/server/src/listing.rs. Another order or name is another signature, and the server refuses it.
  const text = (name: keyof typeof LIST_TYPES) => `${name}(${LIST_TYPES[name].map((f) => `${f.type} ${f.name}`).join(',')})`;
  expect(text('AddMarket')).toBe('AddMarket(string category,string question,string rule,string ifUnclear,string sourceName,string sourceUrl,uint64 tradingEnds,uint64 closeTime,uint64 cancelTime,uint64 disputeWindow,uint128 bond,uint16 feeBps,uint64 validUntil)');
  expect(text('HideMarket')).toBe('HideMarket(bytes32 marketId,uint64 validUntil)');
});

describe('adding it', () => {
  it('signs exactly these words and numbers, for ten minutes of Arc time, and sends them once', async () => {
    expect(await add()).toMatchObject({ state: 'done', id: MARKET, market: expect.objectContaining({ id: MARKET }) });
    expect(post).toHaveBeenCalledTimes(1);
    const [step, body] = post.mock.calls[0];
    expect(step).toBe('add');
    expect(body).toEqual({ market: { ...draft, bond: '50000000', feeBps: 100 }, wallet: owner.address, validUntil: NOW + 600, signature: expect.stringMatching(/^0x/) });
    const message = { ...draft, tradingEnds: BigInt(draft.tradingEnds), closeTime: BigInt(draft.closeTime), cancelTime: BigInt(draft.cancelTime), disputeWindow: BigInt(draft.disputeWindow), feeBps: 100, validUntil: BigInt(NOW + 600) };
    expect(await recoverTypedDataAddress({ domain: orderDomain(rules), types: LIST_TYPES, primaryType: 'AddMarket', message, signature: body.signature })).toBe(owner.address);
  });
  it('asks for no signature when a check fails', async () => {
    role.mockResolvedValue(false); await expect(add()).rejects.toThrow(/needs the PROPOSER role/); role.mockResolvedValue(true);
    await expect(add({ question: '' })).rejects.toThrow(/Nothing was signed/);
    for (const change of [{ chainId: 5042 }, { exchange: USDC }]) await expect(addMarket(clients, { draft, rules: { ...rules, ...change }, post })).rejects.toThrow('not for the network of this page');
    expect(sign).not.toHaveBeenCalled(); expect(post).not.toHaveBeenCalled();
  });
  it('says why the server refused, and that nothing was added', async () => {
    sign.mockRejectedValueOnce(new UserRejectedRequestError(new Error('no'))); await expect(add()).rejects.toThrow('You did not sign, so nothing changed.'); expect(post).not.toHaveBeenCalled();
    for (const [status, code, text] of [[403, 'switched_off', /switched off/], [409, 'market_hidden', /was hidden.*other words/s], [422, 'bad_cancel_time', /cancel time/], [403, 'not_proposer', /PROPOSER/], [422, 'something_new', /did not accept/]] as const) {
      post.mockResolvedValueOnce({ status, json: { error: code } }); await expect(add()).rejects.toThrow(text);
    }
    post.mockResolvedValueOnce({ status: 404, json: null }); await expect(add()).rejects.toThrow(/Sign in again/);
  });
  it('never calls it failed when that is not known, and asks for the market first', async () => {
    const market = { ...marketJson() };
    for (const unclear of [() => post.mockRejectedValueOnce(new Error('off')), () => post.mockResolvedValueOnce({ status: 503, json: { error: 'store_unavailable' } })]) {
      unclear(); site.mockResolvedValueOnce(Response.json(market)); expect(await add()).toMatchObject({ state: 'done', id: MARKET });
      unclear(); expect(await add()).toMatchObject({ state: 'unknown', text: expect.stringMatching(/not known.*harmless/s) });
    }
  });
  it('believes no answer that names another market', async () => {
    post.mockResolvedValueOnce({ status: 201, json: { id: `0x${'9'.repeat(64)}`, market: null } });
    expect(await add()).toMatchObject({ state: 'unknown' });
  });
});

describe('hiding one', () => {
  const hide = () => hideMarket(clients, { id: MARKET, rules, post });
  it('signs the id, and says that it is for good', async () => {
    post.mockResolvedValueOnce({ status: 200, json: { result: 'hidden' } });
    expect(await hide()).toMatchObject({ state: 'done', text: 'The market is off the list, for good.' });
    const [step, body] = post.mock.calls[0]; expect(step).toBe('hide'); expect(body).toEqual({ id: MARKET, wallet: owner.address, validUntil: NOW + 600, signature: expect.any(String) });
    expect(await recoverTypedDataAddress({ domain: orderDomain(rules), types: LIST_TYPES, primaryType: 'HideMarket', message: { marketId: MARKET, validUntil: BigInt(NOW + 600) }, signature: body.signature })).toBe(owner.address);
    post.mockResolvedValueOnce({ status: 200, json: { result: 'not_listed' } }); expect(await hide()).toMatchObject({ state: 'done', text: expect.stringContaining('was not on the list') });
  });
  it('says when people have tokens in it, and when it is not known', async () => {
    post.mockResolvedValueOnce({ status: 409, json: { error: 'has_matches' } }); await expect(hide()).rejects.toThrow(/tokens in this market.*pause/s);
    post.mockResolvedValueOnce({ status: 503, json: { error: 'busy' } }); await expect(hide()).rejects.toThrow(/match is on its way/);
    post.mockRejectedValueOnce(new Error('off')); expect(await hide()).toMatchObject({ state: 'unknown' });
    post.mockRejectedValueOnce(new Error('off')); site.mockResolvedValueOnce(Response.json({ error: 'not_found' }, { status: 404 })); expect(await hide()).toMatchObject({ state: 'done' });
  });
});
