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
}));
const walletClient = vi.hoisted(() => ({ writeContract: vi.fn() }));
const store = vi.hoisted(() => ({ getIntent: vi.fn() }));

vi.mock('viem', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createPublicClient: () => publicClient,
  createWalletClient: () => walletClient,
  http: () => ({}),
}));
vi.mock('viem/accounts', () => ({ privateKeyToAccount: () => ({ address: '0x00000000000000000000000000000000000000aa' }) }));
vi.mock('@/lib/v2-creation-target', () => ({ creationTarget: () => ({ generation: 'v2.1', address: '0x00000000000000000000000000000000000000f1' }) }));
vi.mock('@/lib/x-intents-store', () => store);

import { GET, POST } from '@/app/api/ops/intents/[id]/settle/route';
import { arcChain } from '@/lib/contracts';
import { encodeAbiParameters, encodeEventTopics, toFunctionSelector } from 'viem';
import { ARCSIGNAL_FACTORY_V2_1_ABI } from '@/lib/contracts-v2_1';

const ID = '11111111-2222-3333-4444-555555555555';
const MARKET = '0x00000000000000000000000000000000000000b1' as const;
const ORACLE = '0x00000000000000000000000000000000000000c1';
const KEY = `0x${'ab'.repeat(32)}`;
const ZERO_KEY = `0x${'00'.repeat(32)}`;
const SECRET = 'x'.repeat(24);
const NOW = 1_800_000_000n;
const DAY = 86_400n;
const env = { ...process.env };
const intent = { id: ID, kind: 'event', status: 'published', publishedMarketId: `0x${'cd'.repeat(32)}`, sourceName: 'Federal Reserve', sourceUrl: 'https://www.federalreserve.gov/' };

function chain(over: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    marketById: MARKET, marketState: 0, closeTime: NOW + DAY, tradingCutoff: 3_600n, closedEarlyAt: 0n, oracleState: 0, outcome: 0,
    voidAfter: NOW + 10n * DAY, liveness: DAY, proposerBond: 50_000_000n, oracleRequestKey: ZERO_KEY, oracleAdapter: ORACLE,
    proposer: '0x00000000000000000000000000000000000000aa', balanceOf: 100_000_000n, RESOLUTION_OPERATOR_ROLE: `0x${'11'.repeat(32)}`,
    hasRole: true, getRequest: { state: 1, liveness: DAY }, ...over,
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

const post = async (body: unknown, auth = true): Promise<Response> => (await POST(new Request('http://localhost/x', {
  method: 'POST', body: JSON.stringify(body), headers: auth ? { Authorization: `Bearer ${SECRET}` } : {},
}), { params: Promise.resolve({ id: ID }) }))!;
const get = async (): Promise<Response> => (await GET(new Request('http://localhost/x', { headers: { Authorization: `Bearer ${SECRET}` } }), { params: Promise.resolve({ id: ID }) }))!;

beforeEach(() => {
  Object.assign(process.env, {
    OPS_ADMIN_SECRET: SECRET, ENABLE_X_INTENTS_SETTLE: 'true', RESOLVER_PRIVATE_KEY: '0x' + 'ab'.repeat(32),
  });
  delete process.env.SETTLEMENT_PROPOSER_PRIVATE_KEY;
  publicClient.getChainId.mockResolvedValue(arcChain.id);
  publicClient.getBlock.mockResolvedValue({ timestamp: NOW });
  publicClient.simulateContract.mockReset().mockImplementation((req: object) => Promise.resolve({ request: { sim: true, ...req } }));
  publicClient.estimateContractGas.mockReset().mockResolvedValue(374_097n);
  publicClient.waitForTransactionReceipt.mockReset().mockResolvedValue({ status: 'success', logs: [batchLog(true, MARKET, 'closeEarly()'), batchLog(true)] });
  walletClient.writeContract.mockReset().mockResolvedValue('0xhash');
  store.getIntent.mockReset().mockResolvedValue(intent);
  chain();
});
afterEach(() => { process.env = { ...env }; });

describe('settle route gates', () => {
  it('needs ops auth', async () => { expect((await post({ action: 'close', confirm: MARKET }, false)).status).toBe(401); });
  it('is off unless ENABLE_X_INTENTS_SETTLE=true, for GET and POST', async () => {
    delete process.env.ENABLE_X_INTENTS_SETTLE;
    expect((await post({ action: 'close', confirm: MARKET })).status).toBe(403);
    expect((await get()).status).toBe(403);
    expect(publicClient.readContract).not.toHaveBeenCalled();
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('refuses when the RPC is not Arc testnet', async () => {
    publicClient.getChainId.mockResolvedValue(1);
    expect((await post({ action: 'close', confirm: MARKET })).status).toBe(403);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('refuses a price intent', async () => {
    store.getIntent.mockResolvedValue({ ...intent, kind: 'price' });
    const res = await post({ action: 'close', confirm: MARKET });
    expect(res.status).toBe(400);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('refuses an intent that is not published', async () => {
    store.getIntent.mockResolvedValue({ ...intent, status: 'approved', publishedMarketId: null });
    expect((await post({ action: 'close', confirm: MARKET })).status).toBe(409);
  });
  it('refuses without the typed confirmation, or with another address', async () => {
    expect((await post({ action: 'close' })).status).toBe(400);
    const res = await post({ action: 'close', confirm: '0x00000000000000000000000000000000000000b2' });
    expect(res.status).toBe(400);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
});

describe('close trading now', () => {
  it('simulates then sends factory.batchCloseEarly([market]) and returns the hash', async () => {
    const res = await post({ action: 'close', confirm: MARKET.toUpperCase().replace('0X', '0x') });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'confirmed', hash: '0xhash', action: 'close' });
    const sim = publicClient.simulateContract.mock.calls[0][0];
    expect(sim).toMatchObject({ functionName: 'batchCloseEarly', args: [[MARKET]], address: '0x00000000000000000000000000000000000000f1' });
    expect(walletClient.writeContract).toHaveBeenCalledTimes(1);
  });
  it('refuses a market that is not open', async () => {
    chain({ marketState: 1, closedEarlyAt: NOW - 5n });
    expect((await post({ action: 'close', confirm: MARKET })).status).toBe(409);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('refuses when the wallet lacks the operator role', async () => {
    chain({ hasRole: false });
    expect((await post({ action: 'close', confirm: MARKET })).status).toBe(503);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('returns the revert and sends nothing when the simulation fails', async () => {
    publicClient.simulateContract.mockRejectedValue(Object.assign(new Error('x'), { shortMessage: 'InvalidState()' }));
    const res = await post({ action: 'close', confirm: MARKET });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/InvalidState/);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('reports a receipt timeout as pending with the hash, not as failed', async () => {
    publicClient.waitForTransactionReceipt.mockRejectedValue(new Error('timed out'));
    const res = await post({ action: 'close', confirm: MARKET });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ status: 'pending', hash: '0xhash' });
  });
  it('reports a reverted receipt with the hash', async () => {
    publicClient.waitForTransactionReceipt.mockResolvedValue({ status: 'reverted' });
    const res = await post({ action: 'close', confirm: MARKET });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ status: 'reverted', hash: '0xhash' });
  });
});

describe('request resolution', () => {
  it('sends batchRequestResolution for a closed market', async () => {
    chain({ marketState: 1, closedEarlyAt: NOW - 5n });
    expect((await post({ action: 'request', confirm: MARKET })).status).toBe(200);
    expect(publicClient.simulateContract.mock.calls[0][0]).toMatchObject({ functionName: 'batchRequestResolution', args: [[MARKET]] });
  });
  it('sends with a 50% gas margin over the estimate, so the inner call is not starved', async () => {
    chain({ marketState: 1, closedEarlyAt: NOW - 5n });
    await post({ action: 'request', confirm: MARKET });
    expect(walletClient.writeContract.mock.calls[0][0]).toMatchObject({ gas: 561_145n });
  });
  it('reports no effect when the factory logs the inner call as failed, though the transaction succeeded', async () => {
    chain({ marketState: 1, closedEarlyAt: NOW - 5n });
    publicClient.waitForTransactionReceipt.mockResolvedValue({ status: 'success', logs: [batchLog(false)] });
    const res = await post({ action: 'request', confirm: MARKET });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ status: 'no-effect', hash: '0xhash' });
  });
  it('reports no effect when the receipt has no batch result for this market', async () => {
    chain({ marketState: 1, closedEarlyAt: NOW - 5n });
    publicClient.waitForTransactionReceipt.mockResolvedValue({ status: 'success', logs: [batchLog(true, '0x00000000000000000000000000000000000000b2')] });
    expect(await (await post({ action: 'request', confirm: MARKET })).json()).toMatchObject({ status: 'no-effect' });
  });
});

describe('propose result', () => {
  it('proposes the YES price to the oracle with the request key, and sends no approve', async () => {
    chain(requested);
    const res = await post({ action: 'propose', result: 'YES', confirm: MARKET });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'confirmed', price: (10n ** 18n).toString(), proposerBond: '50000000', bondCovered: true });
    const sim = publicClient.simulateContract.mock.calls[0][0];
    expect(sim).toMatchObject({ address: ORACLE, functionName: 'proposeOutcome', args: [KEY, 10n ** 18n] });
    expect(walletClient.writeContract).toHaveBeenCalledTimes(1);
  });
  it('maps void to 5e17 and NO to 0', async () => {
    chain(requested);
    await post({ action: 'propose', result: 'VOID', confirm: MARKET });
    await post({ action: 'propose', result: 'NO', confirm: MARKET });
    expect(publicClient.simulateContract.mock.calls.map((c) => c[0].args[1])).toEqual([5n * 10n ** 17n, 0n]);
  });
  it('tells the operator to request resolution first', async () => {
    chain({ marketState: 1, closedEarlyAt: NOW - 5n });
    const res = await post({ action: 'propose', result: 'YES', confirm: MARKET });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/Request resolution/);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('refuses an open market and a closed proposal window', async () => {
    expect((await post({ action: 'propose', result: 'YES', confirm: MARKET })).status).toBe(409);
    chain({ ...requested, voidAfter: NOW + 2n * DAY });
    expect((await post({ action: 'propose', result: 'YES', confirm: MARKET })).status).toBe(409);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
  it('refuses below the gas reserve, and still proposes when only the bond is not covered', async () => {
    chain({ ...requested, balanceOf: 10_000n });
    expect((await post({ action: 'propose', result: 'YES', confirm: MARKET })).status).toBe(409);
    chain({ ...requested, balanceOf: 1_000_000n });
    const res = await post({ action: 'propose', result: 'YES', confirm: MARKET });
    expect(res.status).toBe(200);
    expect((await res.json()).bondCovered).toBe(false);
  });
  it('refuses when the key is not the oracle proposer', async () => {
    chain({ ...requested, proposer: '0x00000000000000000000000000000000000000bb' });
    expect((await post({ action: 'propose', result: 'YES', confirm: MARKET })).status).toBe(409);
  });
});

describe('GET live state', () => {
  it('shows phase, times, bond and the source link', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      phase: 'open', actions: ['close'], market: MARKET, closeTime: Number(NOW + DAY), tradingCutoffAt: Number(NOW + DAY - 3_600n),
      proposerBond: '50000000', source: { name: 'Federal Reserve', url: 'https://www.federalreserve.gov/' },
    });
  });
});
