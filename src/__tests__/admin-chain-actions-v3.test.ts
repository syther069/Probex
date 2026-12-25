import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.NEXT_PUBLIC_ARC_NETWORK = 'mainnet'; });

/** The console's settlement actions on V3 (mainnet plan 6.3), against a fake Arc mainnet. No network, no real key. */
const fake = vi.hoisted(() => ({ values: {} as Record<string, unknown>, prelaunch: false }));
const client = vi.hoisted(() => ({
  getChainId: vi.fn(), getBlock: vi.fn(), readContract: vi.fn(), simulateContract: vi.fn(), estimateContractGas: vi.fn(), waitForTransactionReceipt: vi.fn(), multicall: vi.fn(),
}));
const wallet = vi.hoisted(() => ({ writeContract: vi.fn(), chain: vi.fn() }));
const store = vi.hoisted(() => ({ getIntent: vi.fn() }));
const prices = vi.hoisted(() => ({ keepClosingPrice: vi.fn(), priceResult: vi.fn(), recordPriceProposal: vi.fn() }));
const FACTORY = '0x00000000000000000000000000000000000000f3';

vi.mock('viem', async (original) => ({
  ...(await original<object>()), createPublicClient: () => client, http: () => ({}),
  createWalletClient: (o: { chain: { id: number } }) => { wallet.chain(o.chain.id); return wallet; },
}));
vi.mock('viem/accounts', () => ({ privateKeyToAccount: () => ({ address: '0x00000000000000000000000000000000000000aa' }) }));
vi.mock('@/lib/x-intents-store', () => store);
vi.mock('@/lib/admin/price-result', () => prices);
vi.mock('@/lib/networks', async (original) => {
  const real = await original<typeof import('@/lib/networks')>();
  return { ...real, getNetwork: (id: 'testnet' | 'mainnet') => (id === 'mainnet'
    ? { ...real.getNetwork(id), status: fake.prelaunch ? 'prelaunch' : 'live', markets: { version: 'v3', factory: FACTORY, router: null, deploymentBlock: 1n } } : real.getNetwork(id)) };
});

import { encodeAbiParameters, encodeEventTopics, stringToHex, toFunctionSelector } from 'viem';
import { ActionRefused, type Payload } from '@/lib/admin/action-types';
import { CHAIN_HANDLERS } from '@/lib/admin/chain-actions';
import { PROBEX_FACTORY_V3_ABI } from '@/lib/contracts-v3-abis';
import { commitmentHash, priceSpec, stableJson } from '@/lib/market-terms';

const ID = '11111111-2222-3333-4444-555555555555';
const MARKET_ID = `0x${'cd'.repeat(32)}`;
const MARKET = '0x00000000000000000000000000000000000000b1' as const;
const ORACLE = '0x00000000000000000000000000000000000000c1';
const KEY = `0x${'ab'.repeat(32)}`;
const ZERO_KEY = `0x${'00'.repeat(32)}`;
const HOUR = 3_600;
const CLOSE = 1_800_000_000;
const EVIDENCE = { url: 'https://www.opm.gov/status', archiveUrl: 'https://web.archive.org/x', archiveHash: 'a'.repeat(64) };
const REASON = { text: 'OPM published the status before the close time.', url: 'https://www.opm.gov/status' };

const [category, resolutionCriteria] = ['CRYPTO', 'YES if CoinGecko shows BTC at or above $100,000 at close. NO otherwise.'];
const terms = (oracle: unknown) => ({
  ancillaryData: stringToHex(stableJson({ question: 'Will BTC be at $100,000?', category, resolutionCriteria })),
  resolutionSourceHash: commitmentHash({ category, resolutionCriteria, oracle }),
});
const PRICE = terms(priceSpec('BTC', 100_000, CLOSE));
const EVENT = terms(null);
/** Chainlink rounds, oldest first: [price, updatedAt]. */
let rounds: [number, number][];
const round = (i: number) => [(1n << 64n) + BigInt(i + 1), BigInt(Math.round(rounds[i][0] * 1e8)), 0n, BigInt(rounds[i][1]), 0n];

function chain(over: Record<string, unknown> = {}, nowSec = CLOSE + 6 * HOUR) {
  fake.values = {
    marketById: MARKET, marketState: 1, closeTime: BigInt(CLOSE), tradingCutoff: 3_600n, closedEarlyAt: 0n, oracleState: 1, outcome: 0,
    voidAfter: BigInt(CLOSE + 100 * HOUR), liveness: BigInt(2 * HOUR), proposerBond: 50_000_000n, oracleRequestKey: KEY, oracleAdapter: ORACLE, allowsEarlyClose: true,
    proposer: '0x00000000000000000000000000000000000000AA', balanceOf: 100_000_000n, RESOLUTION_OPERATOR_ROLE: `0x${'11'.repeat(32)}`, PAUSER_ROLE: `0x${'22'.repeat(32)}`, hasRole: true,
    globalExposurePaused: false, marketExposurePaused: false, getRequest: { state: 1, liveness: BigInt(2 * HOUR), proposedAt: 0n, proposedPrice: 0n },
    latestRoundData: () => round(rounds.length - 1), getRoundData: ([id]: [bigint]) => round(Number(id - (1n << 64n)) - 1), ...PRICE, ...over,
  };
  client.getBlock.mockResolvedValue({ timestamp: BigInt(nowSec) });
}
const notAsked = { oracleState: 0, oracleRequestKey: ZERO_KEY };
const batchLog = (fn: string) => ({
  address: FACTORY, topics: encodeEventTopics({ abi: PROBEX_FACTORY_V3_ABI, eventName: 'BatchResolutionAction', args: { market: MARKET, selector: toFunctionSelector(fn) } }),
  data: encodeAbiParameters([{ type: 'bool' }, { type: 'bytes' }], [true, '0x']),
});

const sent = vi.fn(async () => {});
async function act(kind: string, input: Payload) {
  const handler = CHAIN_HANDLERS[kind];
  try {
    const { payload, summary } = await handler.prepare('mainnet', input);
    return { payload, summary: Object.fromEntries(summary), ...await handler.run('mainnet', JSON.parse(JSON.stringify(payload)), sent) };
  } catch (error) {
    if (!(error instanceof ActionRefused)) throw error;
    return { status: error.status, message: error.message, summary: {} as Record<string, string>, payload: {} as Payload };
  }
}
const fromPrice = () => act('market.propose', { marketId: MARKET_ID, fromPrice: true });
const byHand = (result: string, evidence: unknown = EVIDENCE) => act('market.propose', { marketId: MARKET_ID, result, evidence });
const written = () => wallet.writeContract.mock.calls.map(([c]) => c);
const coingecko = (price: number | null) => prices.keepClosingPrice.mockResolvedValue(price === null
  ? { observation: null, missing: 'CoinGecko has no price' } : { observation: { provider: 'coingecko', symbol: 'BTC', price, observedAt: CLOSE + 60 }, missing: '' });

beforeEach(() => {
  fake.prelaunch = false;
  vi.stubEnv('ENABLE_X_INTENTS_SETTLE', 'true');
  for (const [i, k] of ['RESOLVER', 'SETTLEMENT_PROPOSER', 'PAUSE_GUARDIAN'].entries()) {
    vi.stubEnv(`${k}_PRIVATE_KEY_MAINNET`, `0x${`a${i}`.repeat(32)}`);
    vi.stubEnv(`${k}_PRIVATE_KEY_TESTNET`, '');
  }
  for (const f of [...Object.values(client), ...Object.values(wallet), ...Object.values(store), ...Object.values(prices), sent]) f.mockReset();
  client.getChainId.mockResolvedValue(5042);
  client.readContract.mockImplementation(async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
    if (!(functionName in fake.values)) throw new Error(`unexpected read ${functionName}`);
    const value = fake.values[functionName];
    return typeof value === 'function' ? value(args) : value;
  });
  client.simulateContract.mockImplementation(async (call: object) => ({ request: call }));
  client.estimateContractGas.mockResolvedValue(200_000n);
  client.waitForTransactionReceipt.mockResolvedValue({ status: 'success', logs: ['closeEarly(bytes32)', 'requestResolution()', 'settleResolution()', 'voidExpiredMarket()'].map(batchLog) });
  wallet.writeContract.mockResolvedValue('0xhash');
  prices.recordPriceProposal.mockResolvedValue(undefined);
  store.getIntent.mockResolvedValue({ id: ID, kind: 'event', status: 'published', publishedMarketId: MARKET_ID, question: 'Will OPM report offices closed?' });
  coingecko(102_000);
  rounds = [[101_900, CLOSE - 900], [102_000, CLOSE - 300], [102_100, CLOSE + 200], [90_000, CLOSE + 900]];
  chain();
});
afterEach(() => vi.unstubAllEnvs());

describe('gates', () => {
  it('nothing is sent in prelaunch, without the settlement switch, or through an RPC on another chain', async () => {
    fake.prelaunch = true;
    expect(await fromPrice()).toMatchObject({ status: 503, message: expect.stringContaining('prelaunch') });
    expect(await act('pause', { paused: true })).toMatchObject({ status: 503 });
    fake.prelaunch = false;
    vi.stubEnv('ENABLE_X_INTENTS_SETTLE', '');
    expect(await fromPrice()).toMatchObject({ status: 503, message: expect.stringContaining('ENABLE_X_INTENTS_SETTLE') });
    vi.stubEnv('ENABLE_X_INTENTS_SETTLE', 'true');
    client.getChainId.mockResolvedValue(5042002);
    expect(await fromPrice()).toMatchObject({ status: 503, message: expect.stringContaining('5042002') });
    expect(wallet.writeContract).not.toHaveBeenCalled();
  });
  it('keeps the request and the proposal apart on V3: the combined step is refused before any chain read', async () => {
    client.readContract.mockClear();
    expect(await act('market.result', { marketId: MARKET_ID, fromPrice: true })).toMatchObject({ status: 400, message: expect.stringContaining('two steps') });
    expect(client.readContract).not.toHaveBeenCalled();
    expect(wallet.writeContract).not.toHaveBeenCalled();
  });
  it('pausing works while the settlement switch is off, through the V3 factory on mainnet', async () => {
    vi.stubEnv('ENABLE_X_INTENTS_SETTLE', '');
    expect(await act('pause', { paused: true })).toMatchObject({ status: 'done' });
    expect(written()[0]).toMatchObject({ address: FACTORY, functionName: 'setGlobalExposurePaused', args: [true] });
    expect(wallet.chain).toHaveBeenCalledWith(5042);
  });
});

describe('request, finalize and void', () => {
  it('requests the result and saves the CoinGecko price at close, which is gone a day later', async () => {
    chain(notAsked);
    const r = await act('market.request', { marketId: MARKET_ID });
    expect(r).toMatchObject({ status: 'done', message: expect.stringContaining('The CoinGecko price at close is saved: BTC $102,000') });
    expect(written()[0]).toMatchObject({ address: FACTORY, functionName: 'batchRequestResolution', args: [[MARKET]] });
    expect(prices.keepClosingPrice).toHaveBeenCalledWith(MARKET_ID, expect.objectContaining({ symbol: 'BTC', targetPrice: 100_000, resolutionTimestamp: CLOSE }));
  });
  it('a price that cannot be saved is said, and never turns a sent request into a failure', async () => {
    chain(notAsked);
    coingecko(null);
    expect(await act('market.request', { marketId: MARKET_ID })).toMatchObject({ status: 'done', message: expect.stringContaining('not saved yet') });
    prices.keepClosingPrice.mockRejectedValue(new Error('no database'));
    expect(await act('market.request', { marketId: MARKET_ID })).toMatchObject({ status: 'done', message: expect.stringContaining('not saved yet') });
    chain({ ...notAsked, ...EVENT });
    expect((await act('market.request', { marketId: MARKET_ID })).message).toBe('Confirmed on chain.');
  });
  it('finalizes after the dispute window, and voids only after the void time', async () => {
    chain({ oracleState: 2, getRequest: { state: 2, liveness: BigInt(2 * HOUR), proposedAt: BigInt(CLOSE + HOUR), proposedPrice: 10n ** 18n } });
    expect(await act('market.settle', { marketId: MARKET_ID })).toMatchObject({ status: 'done', payload: { result: 'YES' } });
    chain();
    expect(await act('market.void', { marketId: MARKET_ID })).toMatchObject({ status: 409 });
    chain({}, CLOSE + 100 * HOUR);
    expect(await act('market.void', { marketId: MARKET_ID })).toMatchObject({ status: 'done' });
    expect(written().map((c) => c.functionName)).toEqual(['batchSettleResolution', 'batchVoidExpired']);
  });
  it('closes the open dispute of a cancelled market, and only then', async () => {
    expect(await act('market.release', { marketId: MARKET_ID })).toMatchObject({ status: 409 });
    chain({ marketState: 3, oracleState: 3, getRequest: { state: 3, liveness: BigInt(2 * HOUR), proposedAt: BigInt(CLOSE + HOUR), proposedPrice: 0n } });
    expect(await act('market.release', { marketId: MARKET_ID })).toMatchObject({ status: 'done' });
    expect(written()[0]).toMatchObject({ address: ORACLE, functionName: 'closeVoided', args: [KEY] });
  });
});

describe('close early', () => {
  const close = (reason: unknown = REASON) => act('market.close', { id: ID, reason });
  beforeEach(() => chain({ ...EVENT, ...notAsked, marketState: 0 }, CLOSE - 10 * HOUR));
  it('sends the hash of the reason and its source, and shows both before the passkey', async () => {
    const hash = commitmentHash({ marketId: MARKET_ID, reason: REASON.text, source: REASON.url });
    const r = await close();
    expect(r).toMatchObject({ status: 'done', summary: { Reason: REASON.text, Source: REASON.url, 'Reason hash on chain': hash } });
    expect(written()[0]).toMatchObject({ functionName: 'batchCloseEarly', args: [[MARKET], [hash]] });
    // The market's own call is estimated with the same hash: a failure inside the batch would be hidden by the factory.
    expect(client.estimateContractGas).toHaveBeenCalledWith(expect.objectContaining({ address: MARKET, functionName: 'closeEarly', args: [hash] }));
  });
  it.each([
    ['no reason', undefined, 400], ['a reason that is too short', { ...REASON, text: 'done' }, 400], ['a source that is not https', { ...REASON, url: 'http://x.example' }, 400],
  ])('refuses %s', async (_, reason, status) => {
    expect((await close(reason ?? {})).status).toBe(status);
    expect(wallet.writeContract).not.toHaveBeenCalled();
  });
  it('refuses a market that was created without early closing', async () => {
    fake.values.allowsEarlyClose = false;
    expect(await close()).toMatchObject({ status: 409, message: expect.stringContaining('without early closing') });
  });
});

describe('propose a price market', () => {
  it('proposes what both sources say, shows every price first, and records it', async () => {
    const r = await fromPrice();
    expect(r).toMatchObject({ status: 'done', payload: { result: 'YES', fromPrice: true } });
    expect(r.summary).toMatchObject({ Target: 'BTC at or above $100,000', 'CoinGecko at close': expect.stringContaining('$102,000'), 'Chainlink before close': expect.stringContaining('$102,000'), 'Chainlink after close': expect.stringContaining('$102,100') });
    expect(written()[0]).toMatchObject({ address: ORACLE, functionName: 'proposeOutcome', args: [KEY, 10n ** 18n] });
    expect(prices.recordPriceProposal).toHaveBeenCalledWith(expect.objectContaining({ marketId: MARKET_ID, closeTime: CLOSE, result: 'YES', txHash: '0xhash' }));
    expect(prices.priceResult).not.toHaveBeenCalled();
  });
  it('waits for the first Chainlink price after close, but has saved the CoinGecko price by then', async () => {
    rounds = rounds.slice(0, 2);
    expect(await fromPrice()).toMatchObject({ status: 409, message: 'Waiting for the first Chainlink price after close. Nothing can be proposed yet.' });
    expect((await byHand('YES')).status).toBe(409);
    expect(prices.keepClosingPrice).toHaveBeenCalled();
    expect(wallet.writeContract).not.toHaveBeenCalled();
  });
  it('when the two clearly disagree only a void is left, whatever the owner chooses', async () => {
    coingecko(95_000);
    expect(await fromPrice()).toMatchObject({ status: 409, message: expect.stringContaining('By hand you can propose void.') });
    for (const wrong of ['YES', 'NO']) expect(await byHand(wrong)).toMatchObject({ status: 409, message: expect.stringContaining('By hand you can propose void.') });
    expect(await byHand('VOID')).toMatchObject({ status: 'done', payload: { price: String(5n * 10n ** 17n) } });
  });
  it('refuses a void, and the losing side, when both sources agree', async () => {
    for (const wrong of ['NO', 'VOID']) expect(await byHand(wrong)).toMatchObject({ status: 409 });
    expect(await byHand('YES')).toMatchObject({ status: 'done' });
  });
  it('a price near the target is for the owner: the side the CoinGecko price names, or a void', async () => {
    coingecko(100_100);
    rounds = [[100_050, CLOSE - 300], [100_200, CLOSE + 200]];
    expect(await fromPrice()).toMatchObject({ status: 409, message: expect.stringContaining('By hand you can propose YES or void.') });
    expect((await byHand('NO')).status).toBe(409);
    expect(await byHand('YES')).toMatchObject({ status: 'done' });
  });
  it('refuses when Chainlink cannot be read, and when the terms do not match the hash on chain', async () => {
    fake.values.latestRoundData = () => { throw new Error('rpc down'); };
    expect(await fromPrice()).toMatchObject({ status: 503, message: expect.stringContaining('Chainlink prices could not be read') });
    chain({ resolutionSourceHash: `0x${'99'.repeat(32)}` });
    for (const r of [await fromPrice(), await byHand('YES')]) expect(r).toMatchObject({ status: 409, message: expect.stringContaining('does not match the hash on chain') });
    expect(wallet.writeContract).not.toHaveBeenCalled();
  });
  it('refuses at run time when the answer is no longer the one signed', async () => {
    const { payload } = await CHAIN_HANDLERS['market.propose'].prepare('mainnet', { marketId: MARKET_ID, fromPrice: true });
    coingecko(95_000);
    await expect(CHAIN_HANDLERS['market.propose'].run('mainnet', JSON.parse(JSON.stringify(payload)), sent)).rejects.toThrow(ActionRefused);
    expect(wallet.writeContract).not.toHaveBeenCalled();
  });
});

describe('propose an event market', () => {
  beforeEach(() => chain(EVENT));
  it('needs an archived copy and its hash, and reads no price', async () => {
    expect((await byHand('YES', { url: EVIDENCE.url })).status).toBe(400);
    expect((await fromPrice()).status).toBe(400);
    expect(await byHand('NO')).toMatchObject({ status: 'done', payload: { evidence: { archiveHash: 'a'.repeat(64) } } });
    expect(prices.keepClosingPrice).not.toHaveBeenCalled();
  });
  it('is refused once a dispute would no longer fit before the void time', async () => {
    chain(EVENT, CLOSE + 50 * HOUR + 1);
    expect(await byHand('NO')).toMatchObject({ status: 409, message: expect.stringContaining('proposal window closed') });
  });
});
