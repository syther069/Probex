import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.NEXT_PUBLIC_ARC_NETWORK = 'testnet'; });

const reads = vi.hoisted(() => ({ handler: (_: { functionName: string; args?: unknown[] }) => 0n as unknown }));
const publicClient = vi.hoisted(() => ({
  getChainId: vi.fn(),
  getBlock: vi.fn(),
  readContract: vi.fn((req: { functionName: string; args?: unknown[] }) => Promise.resolve(reads.handler(req))),
  simulateContract: vi.fn(),
  estimateContractGas: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  multicall: vi.fn(),
}));
const walletClient = vi.hoisted(() => ({ writeContract: vi.fn() }));
const store = vi.hoisted(() => ({ getIntent: vi.fn() }));
const prices = vi.hoisted(() => ({ priceResult: vi.fn(), recordPriceProposal: vi.fn() }));

vi.mock('viem', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createPublicClient: () => publicClient,
  createWalletClient: () => walletClient,
  http: () => ({}),
}));
vi.mock('viem/accounts', () => ({ privateKeyToAccount: () => ({ address: '0x00000000000000000000000000000000000000aa' }) }));
vi.mock('@/lib/v2-creation-target', () => ({ creationTarget: () => ({ generation: 'v2.1', address: '0x00000000000000000000000000000000000000f1' }) }));
vi.mock('@/lib/x-intents-store', () => store);
vi.mock('@/lib/admin/price-result', () => prices);
const official = vi.hoisted(() => ({ marketSource: vi.fn(), readOfficialResult: vi.fn() }));
vi.mock('@/lib/admin/settlement-queue', () => ({ marketSource: official.marketSource }));
vi.mock('@/lib/admin/official-result', () => ({ readOfficialResult: official.readOfficialResult }));

import { ActionRefused, type Payload } from '@/lib/admin/action-types';
import { CHAIN_HANDLERS, parseEvidence, readLiveStates, readPauseState } from '@/lib/admin/chain-actions';
import { arcChain } from '@/lib/contracts';
import { encodeAbiParameters, encodeEventTopics, stringToHex, toFunctionSelector } from 'viem';
import { ARCSIGNAL_FACTORY_V2_1_ABI } from '@/lib/contracts-v2_1';

const ID = '11111111-2222-3333-4444-555555555555';
const MARKET = '0x00000000000000000000000000000000000000b1' as const;
const ORACLE = '0x00000000000000000000000000000000000000c1';
const KEY = `0x${'ab'.repeat(32)}`;
const ZERO_KEY = `0x${'00'.repeat(32)}`;
const MARKET_ID = `0x${'cd'.repeat(32)}`;
const EVIDENCE = { url: 'https://www.federalreserve.gov/decision' };
const NOW = 1_800_000_000n;
const DAY = 86_400n;
const env = { ...process.env };
const intent = { id: ID, kind: 'event', status: 'published', publishedMarketId: `0x${'cd'.repeat(32)}`, sourceName: 'Federal Reserve', sourceUrl: 'https://www.federalreserve.gov/', question: 'Will the Fed cut?', rule: 'YES if it cuts.', ifUnclear: 'NO' };

function chain(over: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    marketById: MARKET, marketState: 0, closeTime: NOW + DAY, tradingCutoff: 3_600n, closedEarlyAt: 0n, oracleState: 0, outcome: 0,
    voidAfter: NOW + 10n * DAY, liveness: DAY, proposerBond: 50_000_000n, oracleRequestKey: ZERO_KEY, oracleAdapter: ORACLE,
    proposer: '0x00000000000000000000000000000000000000aa', balanceOf: 100_000_000n, RESOLUTION_OPERATOR_ROLE: `0x${'11'.repeat(32)}`, PAUSER_ROLE: `0x${'22'.repeat(32)}`,
    globalExposurePaused: false, marketExposurePaused: false,
    hasRole: true, getRequest: { state: 1, liveness: DAY, proposedAt: 0n, proposedPrice: 0n },
    ancillaryData: stringToHex(JSON.stringify({ question: 'Will the Fed cut?', resolutionCriteria: 'YES if it cuts.' })), ...over,
  };
  reads.handler = ({ functionName }) => {
    if (!(functionName in values)) throw new Error(`unexpected read ${functionName}`);
    return values[functionName];
  };
}
const FACTORY = '0x00000000000000000000000000000000000000f1';
/** The factory's BatchResolutionAction log for one market, as a receipt carries it. */
function batchLog(success: boolean, market: `0x${string}` = MARKET, fn = 'requestResolution()') {
  const topics = encodeEventTopics({ abi: ARCSIGNAL_FACTORY_V2_1_ABI, eventName: 'BatchResolutionAction', args: { market, selector: toFunctionSelector(fn) } });
  return { address: FACTORY, topics, data: encodeAbiParameters([{ type: 'bool' }, { type: 'bytes' }], [success, '0x']) };
}
const requested = { marketState: 1, oracleState: 1, oracleRequestKey: KEY, closedEarlyAt: NOW - 10n };

const sent = vi.fn(async () => {});
/** What the console does: prepare, a passkey for that payload, then the run. A refusal carries its status. */
async function act(kind: string, input: Payload) {
  const handler = CHAIN_HANDLERS[kind];
  try {
    const { payload, summary } = await handler.prepare('testnet', input);
    return { payload, summary, ...await handler.run('testnet', JSON.parse(JSON.stringify(payload)), sent) };
  } catch (error) {
    if (!(error instanceof ActionRefused)) throw error;
    return { status: error.status, message: error.message };
  }
}
const close = () => act('market.close', { id: ID });
const request = () => act('market.request', { marketId: MARKET_ID });
const propose = (result: string, evidence: unknown = EVIDENCE) => act('market.propose', { marketId: MARKET_ID, result, evidence });

beforeEach(() => {
  Object.assign(process.env, {
    ENABLE_X_INTENTS_SETTLE: 'true', RESOLVER_PRIVATE_KEY: '0x' + 'ab'.repeat(32), PAUSE_GUARDIAN_PRIVATE_KEY: '0x' + 'ac'.repeat(32),
  });
  delete process.env.SETTLEMENT_PROPOSER_PRIVATE_KEY;
  publicClient.getChainId.mockResolvedValue(arcChain.id);
  publicClient.getBlock.mockResolvedValue({ timestamp: NOW });
  publicClient.simulateContract.mockReset().mockImplementation((req: object) => Promise.resolve({ request: { sim: true, ...req } }));
  // Real numbers from testnet for one request: the factory estimate is far below what the market call needs.
  publicClient.estimateContractGas.mockReset().mockImplementation(async (call: { address: string }) => (call.address === FACTORY ? 157_154n : 336_250n));
  publicClient.waitForTransactionReceipt.mockReset().mockResolvedValue({ status: 'success', logs: [batchLog(true, MARKET, 'closeEarly()'), batchLog(true)] });
  walletClient.writeContract.mockReset().mockResolvedValue('0xhash');
  sent.mockClear();
  store.getIntent.mockReset().mockResolvedValue(intent);
  prices.priceResult.mockReset().mockResolvedValue(null);
  prices.recordPriceProposal.mockReset().mockResolvedValue(undefined);
  official.marketSource.mockReset().mockResolvedValue({ kind: 'event', sourceUrl: 'https://www.federalreserve.gov/' });
  official.readOfficialResult.mockReset().mockResolvedValue(null);
  chain();
});
afterEach(() => { process.env = { ...env }; });

describe('settlement gates', () => {
  it('is off unless ENABLE_X_INTENTS_SETTLE=true, before any chain read', async () => {
    delete process.env.ENABLE_X_INTENTS_SETTLE;
    publicClient.readContract.mockClear();
    for (const r of [await close(), await request(), await propose('YES'), await act('market.void', { marketId: MARKET_ID }), await act('market.settle', { marketId: MARKET_ID })]) expect(r.status).toBe(503);
    expect(publicClient.readContract).not.toHaveBeenCalled();
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('refuses when the RPC is not Arc testnet', async () => {
    publicClient.getChainId.mockResolvedValue(1);
    expect((await close()).status).toBe(503);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('closes early only a published event or word-watch intent', async () => {
    store.getIntent.mockResolvedValue({ ...intent, kind: 'price' });
    expect((await close()).status).toBe(400);
    store.getIntent.mockResolvedValue({ ...intent, status: 'approved', publishedMarketId: null });
    expect((await close()).status).toBe(409);
    store.getIntent.mockResolvedValue(null);
    expect((await close()).status).toBe(409);
    expect((await act('market.close', { id: 'nope' })).status).toBe(400);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('takes the market address from the factory, never from the input, and refuses when it differs from what was signed', async () => {
    const other = '0x00000000000000000000000000000000000000b2';
    const { payload } = await CHAIN_HANDLERS['market.close'].prepare('testnet', { id: ID, market: other });
    expect(payload).toEqual({ id: ID, marketId: MARKET_ID, market: MARKET });
    await expect(CHAIN_HANDLERS['market.close'].run('testnet', { ...payload, market: other }, sent)).rejects.toThrow(/changed since you confirmed/);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
});

describe('close trading now', () => {
  it('simulates, sends factory.batchCloseEarly([market]) once and stores the hash before the receipt', async () => {
    publicClient.waitForTransactionReceipt.mockImplementation(async () => {
      expect(sent).toHaveBeenCalledWith('0xhash');
      return { status: 'success', logs: [batchLog(true, MARKET, 'closeEarly()')] };
    });
    expect(await close()).toMatchObject({ status: 'done' });
    expect(publicClient.simulateContract.mock.calls[0][0]).toMatchObject({ functionName: 'batchCloseEarly', args: [[MARKET]], address: FACTORY });
    expect(walletClient.writeContract).toHaveBeenCalledTimes(1);
  });
  it('refuses a market that is not open', async () => {
    chain({ marketState: 1, closedEarlyAt: NOW - 5n });
    expect((await close()).status).toBe(409);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('refuses when the wallet lacks the operator role', async () => {
    chain({ hasRole: false });
    expect((await close()).status).toBe(503);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('returns the revert and sends nothing when the simulation fails', async () => {
    publicClient.simulateContract.mockRejectedValue(Object.assign(new Error('x'), { shortMessage: 'InvalidState()' }));
    expect(await close()).toMatchObject({ status: 409, message: expect.stringMatching(/InvalidState/) });
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('reports a receipt timeout as unknown with the hash stored, not as failed', async () => {
    publicClient.waitForTransactionReceipt.mockRejectedValue(new Error('timed out'));
    expect((await close()).status).toBe('unknown');
    expect(sent).toHaveBeenCalledWith('0xhash');
  });
  it('reports a send that errors as unknown, because it may have reached the network, and never sends again', async () => {
    walletClient.writeContract.mockRejectedValue(new Error('socket hang up'));
    expect((await close()).status).toBe('unknown');
    expect(walletClient.writeContract).toHaveBeenCalledTimes(1);
    expect(sent).not.toHaveBeenCalled();
  });
  it('reports a reverted receipt as failed', async () => {
    publicClient.waitForTransactionReceipt.mockResolvedValue({ status: 'reverted' });
    expect((await close()).status).toBe('failed');
  });
});

describe('request resolution', () => {
  beforeEach(() => chain({ marketState: 1, closedEarlyAt: NOW - 5n }));
  it('sends batchRequestResolution for a closed market, with a 50% gas margin so the inner call is not starved', async () => {
    expect((await request()).status).toBe('done');
    expect(publicClient.simulateContract.mock.calls[0][0]).toMatchObject({ functionName: 'batchRequestResolution', args: [[MARKET]] });
    expect(walletClient.writeContract.mock.calls[0][0]).toMatchObject({ gas: 740_106n });
    expect(publicClient.estimateContractGas).toHaveBeenCalledWith(expect.objectContaining({ account: FACTORY, address: MARKET, functionName: 'requestResolution' }));
  });
  it('reports no effect when the factory logs the inner call as failed, or logs nothing for this market', async () => {
    for (const log of [batchLog(false), batchLog(true, '0x00000000000000000000000000000000000000b2')]) {
      publicClient.waitForTransactionReceipt.mockResolvedValue({ status: 'success', logs: [log] });
      expect(await request()).toMatchObject({ status: 'failed', message: expect.stringMatching(/no effect/) });
    }
  });
});

describe('propose result', () => {
  beforeEach(() => chain(requested));
  it('proposes the YES price to the oracle with the request key, and sends no approve', async () => {
    const r = await propose('YES');
    expect(r).toMatchObject({ status: 'done', payload: { result: 'YES', price: (10n ** 18n).toString(), requestKey: KEY, evidence: { url: EVIDENCE.url } } });
    expect(publicClient.simulateContract.mock.calls[0][0]).toMatchObject({ address: ORACLE, functionName: 'proposeOutcome', args: [KEY, 10n ** 18n] });
    expect(walletClient.writeContract).toHaveBeenCalledTimes(1);
  });
  it('maps void to 5e17 and NO to 0', async () => {
    await propose('VOID');
    await propose('NO');
    expect(publicClient.simulateContract.mock.calls.map((c) => c[0].args[1])).toEqual([5n * 10n ** 17n, 0n]);
  });
  it('tells the owner to request resolution first', async () => {
    chain({ marketState: 1, closedEarlyAt: NOW - 5n });
    expect(await propose('YES')).toMatchObject({ status: 409, message: expect.stringMatching(/Request resolution/) });
  });
  it('refuses an open market, a closed proposal window, another result and a missing one', async () => {
    chain();
    expect((await propose('YES')).status).toBe(409);
    chain({ ...requested, voidAfter: NOW + 2n * DAY });
    expect((await propose('YES')).status).toBe(409);
    expect((await propose('yes')).status).toBe(400);
    expect((await propose('')).status).toBe(400);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('refuses below the gas reserve, and still proposes when only the bond is not covered', async () => {
    chain({ ...requested, balanceOf: 10_000n });
    expect((await propose('YES')).status).toBe(409);
    chain({ ...requested, balanceOf: 1_000_000n });
    const r = await propose('YES') as { status: string; summary: [string, string][] };
    expect(r.status).toBe('done');
    expect(Object.fromEntries(r.summary)['Market bond']).toMatch(/more than the proposer wallet holds/);
  });
  it('refuses when the key is not the oracle proposer', async () => {
    chain({ ...requested, proposer: '0x00000000000000000000000000000000000000bb' });
    expect((await propose('YES')).status).toBe(409);
  });
  it('refuses at run time when the market has another request than the one signed', async () => {
    const { payload } = await CHAIN_HANDLERS['market.propose'].prepare('testnet', { marketId: MARKET_ID, result: 'YES', evidence: EVIDENCE });
    chain({ ...requested, oracleRequestKey: `0x${'ef'.repeat(32)}` });
    await expect(CHAIN_HANDLERS['market.propose'].run('testnet', payload, sent)).rejects.toThrow(/changed since you confirmed/);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
});

describe('gas of a factory batch', () => {
  it('refuses before sending when the market call itself would fail: the factory would hide that', async () => {
    chain({ marketState: 1 });
    publicClient.estimateContractGas.mockImplementation(async (call: { address: string }) => {
      if (call.address === MARKET) throw new Error('execution reverted: InvalidState()');
      return 157_154n;
    });
    expect(await request()).toMatchObject({ status: 409, message: expect.stringMatching(/would revert.*InvalidState/) });
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
});

describe('propose a price market', () => {
  const observation = { provider: 'coingecko', symbol: 'BTC', price: 46_613.12, observedAt: Number(NOW) - 100 };
  const read = (over: object = {}) => ({
    symbol: 'BTC', targetPrice: 45_000, sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin', observation,
    second: { price: 46_600, observedAt: Number(NOW) - 100, sourceUrl: 'https://exchange.coinbase.com/trade/BTC-USD' }, stated: 'YES',
    decision: { action: 'propose', questionResult: 'YES', price: 10n ** 18n, reason: 'above' }, ...over,
  });
  const fromPrice = () => act('market.propose', { marketId: MARKET_ID, fromPrice: true });
  beforeEach(() => { chain(requested); prices.priceResult.mockResolvedValue(read()); });

  it('takes the result from the price at close, shows that price before the passkey and records it', async () => {
    const r = await fromPrice() as { status: string; summary: [string, string][] };
    expect(r).toMatchObject({ status: 'done', payload: { fromPrice: true, result: 'YES', observation, evidence: { url: 'https://www.coingecko.com/en/coins/bitcoin' } } });
    expect(Object.fromEntries(r.summary)['Price at close']).toMatch(/\$46,613\.12 .*target \$45,000/);
    expect(publicClient.simulateContract.mock.calls[0][0]).toMatchObject({ functionName: 'proposeOutcome', args: [KEY, 10n ** 18n] });
    expect(prices.recordPriceProposal).toHaveBeenCalledWith(expect.objectContaining({ marketId: MARKET_ID, observation, result: 'YES', txHash: '0xhash' }));
  });
  it('keeps the browser from choosing: a result sent along is ignored', async () => {
    const { payload } = await CHAIN_HANDLERS['market.propose'].prepare('testnet', { marketId: MARKET_ID, fromPrice: true, result: 'NO' });
    expect(payload.result).toBe('YES');
  });
  it('before close it says when the market closes, and asks for no price', async () => {
    chain({ ...requested, marketState: 0 });
    expect(await fromPrice()).toMatchObject({ status: 409, message: expect.stringMatching(/still open until/) });
    expect(prices.priceResult).not.toHaveBeenCalled();
  });
  it('refuses when there is no usable price, and never guesses', async () => {
    prices.priceResult.mockResolvedValue(read({ observation: null, stated: null, decision: { action: 'manual-review', reason: 'CoinGecko has no price' } }));
    expect(await fromPrice()).toMatchObject({ status: 409, message: expect.stringMatching(/CoinGecko has no price.*by hand/) });
    prices.priceResult.mockResolvedValue(null);
    expect(await fromPrice()).toMatchObject({ status: 400 });
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('by hand: refuses a result the closing price contradicts, and allows it with a source when there is no price', async () => {
    expect(await propose('NO')).toMatchObject({ status: 409, message: expect.stringMatching(/closing price says YES/) });
    expect(await propose('VOID')).toMatchObject({ status: 409 });
    expect(walletClient.writeContract).not.toHaveBeenCalled();
    prices.priceResult.mockResolvedValue(read({ observation: null, stated: null, decision: { action: 'manual-review', reason: 'CoinGecko has no price' } }));
    const r = await propose('NO') as { status: string; summary: [string, string][] };
    expect(r.status).toBe('done');
    expect(Object.fromEntries(r.summary)['Price at close']).toMatch(/CoinGecko has no price/);
    expect(prices.recordPriceProposal).not.toHaveBeenCalled();
  });
  it('shows the second price, and while the two sources disagree only the CoinGecko answer can be proposed, by hand', async () => {
    const { summary } = await CHAIN_HANDLERS['market.propose'].prepare('testnet', { marketId: MARKET_ID, fromPrice: true });
    expect(Object.fromEntries(summary)['Second price']).toMatch(/\$46,600 on Coinbase/);
    prices.priceResult.mockResolvedValue(read({ decision: { action: 'manual-review', reason: 'the two price sources do not agree' } }));
    expect(await fromPrice()).toMatchObject({ status: 409, message: expect.stringMatching(/do not agree/) });
    expect(await propose('NO')).toMatchObject({ status: 409, message: expect.stringMatching(/closing price says YES/) });
    expect(await propose('VOID')).toMatchObject({ status: 409 });
    expect(walletClient.writeContract).not.toHaveBeenCalled();
    expect((await propose('YES')).status).toBe('done');
  });
  it('at run time a small correction of the same answer passes, and another answer is refused', async () => {
    const { payload } = await CHAIN_HANDLERS['market.propose'].prepare('testnet', { marketId: MARKET_ID, fromPrice: true });
    prices.priceResult.mockResolvedValue(read({ observation: { ...observation, price: 46_600 } }));
    expect((await CHAIN_HANDLERS['market.propose'].run('testnet', payload, sent)).status).toBe('done');
    expect(prices.recordPriceProposal).toHaveBeenCalledWith(expect.objectContaining({ observation }));
    prices.priceResult.mockResolvedValue(read({ stated: 'NO', decision: { action: 'propose', questionResult: 'NO', price: 0n, reason: 'below' } }));
    await expect(CHAIN_HANDLERS['market.propose'].run('testnet', payload, sent)).rejects.toThrow(/changed since you confirmed/);
    expect(walletClient.writeContract).toHaveBeenCalledTimes(1);
  });
  it('a failed record never turns a sent proposal into a failure', async () => {
    prices.recordPriceProposal.mockRejectedValue(new Error('table missing'));
    expect((await fromPrice()).status).toBe('done');
  });
});

describe('request and propose in one confirmation', () => {
  const observation = { provider: 'coingecko', symbol: 'BTC', price: 46_613.12, observedAt: Number(NOW) - 100 };
  const priced = (over: object = {}) => ({
    symbol: 'BTC', targetPrice: 45_000, sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin', observation, second: { price: 46_600, observedAt: Number(NOW) - 100, sourceUrl: 'https://exchange.coinbase.com/trade/BTC-USD' },
    stated: 'YES', decision: { action: 'propose', questionResult: 'YES', price: 10n ** 18n, reason: 'above' }, ...over,
  });
  const closed = { marketState: 1 };
  const result = (input: Payload = { fromPrice: true }) => act('market.result', { marketId: MARKET_ID, ...input }) as Promise<{ status: string | number; message: string; payload: Payload; summary: [string, string][] }>;
  const sentCalls = () => walletClient.writeContract.mock.calls.map(([call]) => call.functionName);
  /** The request is mined when it is sent, as on Arc, so the next read finds it. */
  const mines = (after: Record<string, unknown> = {}) => walletClient.writeContract.mockImplementation(async ({ functionName }: { functionName: string }) => {
    if (functionName === 'batchRequestResolution') { chain({ ...requested, closedEarlyAt: 0n, ...after }); return '0xrequest'; }
    return '0xproposal';
  });
  beforeEach(() => { chain(closed); mines(); prices.priceResult.mockResolvedValue(priced()); });

  it('requests, then proposes the result of the closing price, and says when it can be final', async () => {
    const r = await result();
    expect(r).toMatchObject({ status: 'done', message: expect.stringMatching(/Requested in 0xrequest and proposed\. .*finalized in 24 hours/), payload: { result: 'YES', fromPrice: true, requestKey: ZERO_KEY } });
    expect(Object.fromEntries(r.summary)['Steps']).toBe('Request resolution, then propose YES');
    expect(sentCalls()).toEqual(['batchRequestResolution', 'proposeOutcome']);
    expect(walletClient.writeContract.mock.calls[1][0]).toMatchObject({ args: [KEY, 10n ** 18n] });
    expect(sent.mock.calls).toEqual([['0xrequest'], ['0xproposal']]);
    expect(prices.recordPriceProposal).toHaveBeenCalledWith(expect.objectContaining({ result: 'YES', txHash: '0xproposal' }));
  });
  it('only proposes when resolution was requested before', async () => {
    chain(requested);
    const r = await result();
    expect(r.status).toBe('done');
    expect(Object.fromEntries(r.summary)['Steps']).toBe('Propose YES');
    expect(sentCalls()).toEqual(['proposeOutcome']);
  });
  it('checks everything the proposal needs before the request is sent', async () => {
    const refused = async (over: Record<string, unknown>, reason: RegExp, input?: Payload) => {
      chain({ ...closed, ...over });
      expect(await result(input)).toMatchObject({ status: expect.any(Number), message: expect.stringMatching(reason) });
    };
    await refused({ marketState: 0 }, /still open until/);
    await refused({ voidAfter: NOW + 3n * DAY - 1n }, /proposal window closed/);
    await refused({ proposer: '0x00000000000000000000000000000000000000bb' }, /not the oracle proposer/);
    await refused({ balanceOf: 10n }, /gas reserve/);
    await refused({ hasRole: false }, /resolution operator role/);
    await refused({ oracleState: 2, oracleRequestKey: KEY, getRequest: { state: 2, liveness: DAY, proposedAt: NOW, proposedPrice: 0n } }, /already proposed/);
    await refused({}, /closing price says YES/, { result: 'NO', evidence: EVIDENCE });
    prices.priceResult.mockResolvedValue(priced({ decision: { action: 'manual-review', reason: 'the two price sources do not agree' } }));
    await refused({}, /do not agree/);
    delete process.env.ENABLE_X_INTENTS_SETTLE;
    await refused({}, /ENABLE_X_INTENTS_SETTLE/);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('sends no proposal after a request that failed or was not confirmed', async () => {
    publicClient.waitForTransactionReceipt.mockResolvedValueOnce({ status: 'reverted', logs: [] });
    expect(await result()).toMatchObject({ status: 'failed', message: expect.stringMatching(/^Step 1 of 2, the request: The transaction reverted/) });
    chain(closed);
    publicClient.waitForTransactionReceipt.mockRejectedValueOnce(new Error('timeout'));
    expect(await result()).toMatchObject({ status: 'unknown', message: expect.stringMatching(/^Step 1 of 2, the request: Sent, but not confirmed/) });
    expect(sentCalls()).toEqual(['batchRequestResolution', 'batchRequestResolution']);
  });
  it('says that only the request went through when the proposal is refused, and the next press only proposes', async () => {
    publicClient.simulateContract.mockImplementation(async (req: { functionName: string }) => {
      if (req.functionName === 'proposeOutcome') throw new Error('TooLateToPropose');
      return { request: { sim: true, ...req } };
    });
    const r = await result();
    expect(r).toMatchObject({ status: 'failed', message: expect.stringMatching(/^Resolution is requested \(step 1 of 2\), but no result was proposed: .*TooLateToPropose.* Press the button again/) });
    publicClient.simulateContract.mockImplementation((req: object) => Promise.resolve({ request: { sim: true, ...req } }));
    expect((await result()).status).toBe('done');
    expect(sentCalls()).toEqual(['batchRequestResolution', 'proposeOutcome']);
  });
  it('is unconfirmed, never failed, once the proposal itself may be out', async () => {
    publicClient.waitForTransactionReceipt.mockResolvedValueOnce({ status: 'success', logs: [batchLog(true)] }).mockRejectedValueOnce(new Error('timeout'));
    expect(await result()).toMatchObject({ status: 'unknown', message: expect.stringMatching(/^Step 2 of 2, the proposal: Sent, but not confirmed/) });
    chain(closed);
    sent.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('db down'));
    expect(await result()).toMatchObject({ status: 'unknown' });
  });
  it('refuses when someone requested resolution between the confirmation and the run', async () => {
    const { payload } = await CHAIN_HANDLERS['market.result'].prepare('testnet', { marketId: MARKET_ID, fromPrice: true });
    chain(requested);
    await expect(CHAIN_HANDLERS['market.result'].run('testnet', payload, sent)).rejects.toThrow(/changed since you confirmed/);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });

  describe('for an event', () => {
    const reading = { answer: 'NO', value: '3.75 to 4 percent', sourceUrl: 'https://www.federalreserve.gov/x.htm', reason: 'Read from the statement' };
    beforeEach(() => { prices.priceResult.mockResolvedValue(null); });
    it('takes the result and the evidence from the official source, read by the server from the rule on chain', async () => {
      official.readOfficialResult.mockResolvedValue(reading);
      const r = await result({ fromSource: true, result: 'YES', evidence: { url: 'https://evil.example/' } });
      expect(r).toMatchObject({ status: 'done', payload: { result: 'NO', fromSource: true, evidence: { url: reading.sourceUrl, note: reading.value } } });
      expect(official.readOfficialResult).toHaveBeenCalledWith({ kind: 'event', sourceUrl: 'https://www.federalreserve.gov/', question: 'Will the Fed cut?', rule: 'YES if it cuts.' });
      expect(prices.recordPriceProposal).not.toHaveBeenCalled();
    });
    it('refuses to use a source that gives no answer', async () => {
      expect(await result({ fromSource: true })).toMatchObject({ status: 400, message: expect.stringMatching(/choose the result/) });
      official.readOfficialResult.mockResolvedValue({ ...reading, answer: null, reason: 'The statement is not published yet.' });
      expect(await result({ fromSource: true })).toMatchObject({ status: 409, message: expect.stringMatching(/not published yet/) });
      expect(walletClient.writeContract).not.toHaveBeenCalled();
    });
    it('by hand: needs a result and its source, and shows what the official source says beside it', async () => {
      expect((await result({ evidence: EVIDENCE })).status).toBe(400);
      expect((await result({ result: 'YES' })).status).toBe(400);
      official.readOfficialResult.mockResolvedValue(reading);
      const r = await result({ result: 'YES', evidence: EVIDENCE });
      expect(r.status).toBe('done');
      expect(Object.fromEntries(r.summary)['The official source says']).toBe('NO: 3.75 to 4 percent');
      official.readOfficialResult.mockRejectedValue(new Error('timeout'));
      chain(closed);
      expect((await result({ result: 'YES', evidence: EVIDENCE })).status).toBe('done');
    });
  });
});

describe('finalize a result', () => {
  const proposed = { marketState: 1, oracleState: 2, oracleRequestKey: KEY, getRequest: { state: 2, liveness: DAY, proposedAt: NOW - DAY, proposedPrice: 10n ** 18n } };
  const settle = () => act('market.settle', { marketId: MARKET_ID });
  beforeEach(() => {
    chain(proposed);
    publicClient.waitForTransactionReceipt.mockResolvedValue({ status: 'success', logs: [batchLog(true, MARKET, 'settleResolution()')] });
  });
  it('sends batchSettleResolution once the window is over, with the result in what the passkey signs', async () => {
    const r = await settle() as { status: string; summary: [string, string][] };
    expect(r).toMatchObject({ status: 'done', payload: { marketId: MARKET_ID, market: MARKET, result: 'YES' } });
    expect(Object.fromEntries(r.summary)['Final result']).toBe('YES');
    expect(publicClient.simulateContract.mock.calls[0][0]).toMatchObject({ functionName: 'batchSettleResolution', args: [[MARKET]], address: FACTORY });
    expect(CHAIN_HANDLERS['market.settle'].waits).toBe(false);
  });
  it('works past the void time, and refuses inside the window or after a dispute', async () => {
    chain({ ...proposed, voidAfter: NOW - 1n });
    expect((await settle()).status).toBe('done');
    chain({ ...proposed, getRequest: { ...proposed.getRequest, proposedAt: NOW - DAY + 1n } });
    expect(await settle()).toMatchObject({ status: 409, message: expect.stringMatching(/dispute window/) });
    chain({ ...proposed, oracleState: 3, getRequest: { ...proposed.getRequest, state: 3 } });
    expect((await settle()).status).toBe(409);
    expect(walletClient.writeContract).toHaveBeenCalledTimes(1);
  });
  it('refuses at run time when the proposed result is not the one signed', async () => {
    const { payload } = await CHAIN_HANDLERS['market.settle'].prepare('testnet', { marketId: MARKET_ID });
    chain({ ...proposed, getRequest: { ...proposed.getRequest, proposedPrice: 0n } });
    await expect(CHAIN_HANDLERS['market.settle'].run('testnet', payload, sent)).rejects.toThrow(/changed since you confirmed/);
  });
});

describe('live states for the queue', () => {
  it('reads the state of each market and when a proposal can be finalized, and leaves out one it cannot read', async () => {
    const ok = (result: unknown) => ({ status: 'success', result });
    publicClient.multicall
      .mockResolvedValueOnce([ok(1), ok(2), ok(KEY), ok(ORACLE), ok(0), ok(0), ok(ZERO_KEY), ok(ORACLE), { status: 'failure', error: new Error('x') }, ok(0), ok(ZERO_KEY), ok(ORACLE)])
      .mockResolvedValueOnce([ok({ state: 2, liveness: DAY, proposedAt: NOW, proposedPrice: 0n })]);
    const live = await readLiveStates('testnet', ['0xA1', '0xB2', '0xC3']);
    expect(live.get('0xa1')).toEqual({ state: 'CLOSED', oracleState: 'PROPOSED', disputeEndsAt: Number(NOW + DAY), proposed: 'NO' });
    expect(live.get('0xb2')).toEqual({ state: 'OPEN', oracleState: 'NONE', disputeEndsAt: null, proposed: null });
    expect(live.has('0xc3')).toBe(false);
  });
});

describe('proposal evidence', () => {
  it('needs an https source; the archive and its hash are optional on testnet and required on mainnet', () => {
    expect(parseEvidence('testnet', EVIDENCE)).toEqual({ url: EVIDENCE.url, archiveUrl: null, archiveHash: null, note: null });
    for (const url of [undefined, '', 'http://a.gov/x', 'javascript:alert(1)', 'https://user:pw@a.gov/']) expect(() => parseEvidence('testnet', { url })).toThrow(ActionRefused);
    expect(() => parseEvidence('testnet', { ...EVIDENCE, archiveHash: 'abc' })).toThrow(/SHA-256/);
    expect(() => parseEvidence('mainnet', EVIDENCE)).toThrow(/archived copy/);
    expect(() => parseEvidence('mainnet', { ...EVIDENCE, archiveUrl: 'https://archive.org/x' })).toThrow(/archived copy/);
    expect(parseEvidence('mainnet', { ...EVIDENCE, archiveUrl: 'https://archive.org/x', archiveHash: `0x${'AB'.repeat(32)}` })).toMatchObject({ archiveHash: 'ab'.repeat(32) });
  });
});

describe('void an expired market', () => {
  const late = { marketState: 1, voidAfter: NOW };
  const voidIt = () => act('market.void', { marketId: MARKET_ID });
  it('sends batchVoidExpired only once the void time has passed', async () => {
    chain(late);
    publicClient.waitForTransactionReceipt.mockResolvedValue({ status: 'success', logs: [batchLog(true, MARKET, 'voidExpiredMarket()')] });
    expect((await voidIt()).status).toBe('done');
    expect(publicClient.simulateContract.mock.calls[0][0]).toMatchObject({ functionName: 'batchVoidExpired', args: [[MARKET]], address: FACTORY });
    chain({ ...late, voidAfter: NOW + 1n });
    expect((await voidIt()).status).toBe(409);
    chain({ ...late, oracleState: 2 });
    expect((await voidIt()).status).toBe(409);
    expect(walletClient.writeContract).toHaveBeenCalledTimes(1);
  });
  it('refuses an id the factory does not know, or that is not an id', async () => {
    chain({ ...late, marketById: `0x${'0'.repeat(40)}` });
    expect((await voidIt()).status).toBe(409);
    expect((await act('market.void', { marketId: '0x12' })).status).toBe(400);
  });
});

describe('pause controls', () => {
  it('pauses every market or one market through the factory', async () => {
    expect((await act('pause', { paused: true })).status).toBe('done');
    expect((await act('pause', { paused: true, marketId: MARKET_ID })).status).toBe('done');
    expect(publicClient.simulateContract.mock.calls.map((c) => [c[0].functionName, c[0].args])).toEqual([
      ['setGlobalExposurePaused', [true]], ['setMarketExposurePaused', [MARKET, true]],
    ]);
  });
  it('works while the settlement switch is off, and is never blocked by another action', async () => {
    delete process.env.ENABLE_X_INTENTS_SETTLE;
    expect((await act('pause', { paused: true })).status).toBe('done');
    expect(CHAIN_HANDLERS.pause.target({ paused: true, marketId: MARKET_ID })).toBeNull();
    expect(CHAIN_HANDLERS.pause.waits).toBe(false);
  });
  it('needs its own key and the pauser role: the operator key is no fallback', async () => {
    delete process.env.PAUSE_GUARDIAN_PRIVATE_KEY;
    expect(await act('pause', { paused: true })).toMatchObject({ status: 503, message: expect.stringMatching(/PAUSE_GUARDIAN_PRIVATE_KEY/) });
    process.env.PAUSE_GUARDIAN_PRIVATE_KEY = '0x' + 'ac'.repeat(32);
    chain({ hasRole: false });
    expect((await act('pause', { paused: true })).status).toBe(503);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('refuses a pause that is already in place, and a value that is not true or false', async () => {
    chain({ globalExposurePaused: true });
    expect((await act('pause', { paused: true })).status).toBe(409);
    expect((await act('pause', { paused: 'true' })).status).toBe(400);
    expect((await act('pause', { paused: false })).status).toBe('done');
  });
  it('shows a flag it could not read as unknown', async () => {
    chain({ globalExposurePaused: true });
    publicClient.multicall.mockResolvedValue([{ status: 'success', result: true }, { status: 'failure', error: new Error('x') }]);
    const state = await readPauseState('testnet', ['0xa', '0xb']);
    expect(state.global).toBe(true);
    expect([...state.markets.values()]).toEqual([true, null]);
  });
});

it('only a publish or a proposal waits on mainnet: closing, requesting, finalizing, voiding and pausing act at once', () => {
  expect(Object.entries(CHAIN_HANDLERS).filter(([, h]) => h.waits).map(([kind]) => kind)).toEqual(['market.propose', 'market.result']);
});
