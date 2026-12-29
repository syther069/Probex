import {
  decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, getAddress, multicall3Abi, numberToHex, pad, toFunctionSelector,
  type Abi, type AbiEvent, type AbiFunction, type Address, type Hex,
} from 'viem';
import { readFileSync } from 'node:fs';
import { arcTestnet } from 'viem/chains';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { indexNextBlocks, refreshMarkets, type IndexerTarget } from '@/lib/market-indexer';
import { ARCSIGNAL_FACTORY_V2_1_ABI, ARCSIGNAL_MARKET_V2_1_ABI, SETTLEMENT_ORACLE_V2_1_ABI } from '@/lib/contracts-v2_1';
import { USDC_ABI } from '@/lib/contracts';

/** A stand-in for Arc's public RPC. It refuses more than 20 contracts in one log query, as the real one does. */
const MAX_ADDRESSES = 20;
const addr = (n: number) => getAddress(pad(numberToHex(n), { size: 20 }));
const FACTORY = addr(0xfa), ROUTER = addr(0xf0), ORACLE = addr(0x0a), MULTICALL = getAddress('0xca11bde05977b3631167028862be2a173976ca11');
const REGISTRIES = { categoryRegistry: addr(0xc1), oraclePolicyRegistry: addr(0xc2), feeController: addr(0xc3) } as const;
const USDC = getAddress('0x3600000000000000000000000000000000000000');
const market = (i: number) => ({ id: pad(numberToHex(i), { size: 32 }), market: addr(0x1000 + i), amm: addr(0x2000 + i), yes: addr(0x3000 + i), no: addr(0x4000 + i) });
type Log = { address: Address; topics: Hex[]; data: Hex };

let requests: { method: string; addresses: string[] }[];
let logs: Log[];
let refuse: ((method: string) => { code: number; message: string } | null) | null;
let committed: string[];
let updates: { text: string; values: unknown[] }[];
let callBlocks: string[];
let receiptBlock: number | null;
/** Requests and pauses in the order they happened. */
let order: string[];

const functions = [...ARCSIGNAL_MARKET_V2_1_ABI, ...ARCSIGNAL_FACTORY_V2_1_ABI, ...USDC_ABI] as unknown as Abi;
const bySelector = new Map(functions.filter((x): x is AbiFunction => x.type === 'function').map((f) => [toFunctionSelector(f), f]));

/** The answer of one contract read. Only what the indexer keeps apart is real; every other number is 1. */
function read(to: Address, data: Hex): Hex {
  const f = bySelector.get(data.slice(0, 10) as Hex)!;
  const m = [...Array(40).keys()].map(market).find((x) => x.market === to);
  const named: Record<string, unknown> = {
    ...REGISTRIES, marketId: m?.id, amm: m?.amm, yesToken: m?.yes, noToken: m?.no, collateral: USDC, oracleAdapter: ORACLE, metadataURI: 'ipfs://x',
    marketState: 0, oracleState: 0, outcome: 0,
  };
  const type = f.outputs[0].type;
  const value = named[f.name] ?? (type === 'bytes32' ? pad('0x1', { size: 32 }) : /^uint(8|16|32)$/.test(type) ? 1 : 1n);
  return encodeFunctionResult({ abi: [f], functionName: f.name, result: value as never });
}

function answer(method: string, params: never[]): unknown {
  if (method === 'eth_chainId') return numberToHex(arcTestnet.id);
  if (method === 'eth_blockNumber') return numberToHex(1_000_001);
  if (method === 'eth_getBlockByNumber') return { number: params[0], hash: pad('0xb', { size: 32 }), timestamp: '0x1', transactions: [] };
  if (method === 'eth_getTransactionReceipt') {
    return receiptBlock === null ? null : { transactionHash: params[0], blockNumber: numberToHex(receiptBlock), blockHash: pad('0xb', { size: 32 }), status: '0x1', logs: [], transactionIndex: '0x0', gasUsed: '0x1', cumulativeGasUsed: '0x1', effectiveGasPrice: '0x1', type: '0x2' };
  }
  if (method === 'eth_call') {
    callBlocks.push(String(params[1]));
    const { to, data } = params[0] as { to: Address; data: Hex };
    if (getAddress(to) !== MULTICALL) return read(getAddress(to), data);
    const { args } = decodeFunctionData({ abi: multicall3Abi, data });
    const calls = args![0] as readonly { target: Address; callData: Hex }[];
    return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: calls.map((c) => ({ success: true, returnData: read(getAddress(c.target), c.callData) })) });
  }
  if (method === 'eth_getLogs') {
    const asked = [(params[0] as { address: Address | Address[] }).address].flat().map((a) => getAddress(a));
    return logs.filter((l) => asked.includes(l.address)).map((l, i) => ({
      ...l, blockNumber: numberToHex(900_100), blockHash: pad('0xb', { size: 32 }), transactionHash: pad(numberToHex(i + 1), { size: 32 }), logIndex: numberToHex(i), transactionIndex: '0x0', removed: false,
    }));
  }
  throw new Error(`unexpected ${method}`);
}

beforeEach(() => {
  requests = []; logs = []; refuse = null; committed = []; updates = []; callBlocks = []; receiptBlock = 900_500; order = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
    const { id, method, params } = JSON.parse(init.body);
    const addresses = method === 'eth_getLogs' ? [params[0].address].flat() : [];
    requests.push({ method, addresses });
    order.push(method);
    const error = refuse?.(method) ?? (addresses.length > MAX_ADDRESSES ? { code: -32602, message: 'requested range too large' } : null);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result: answer(method, params) }) }), { headers: { 'content-type': 'application/json' } });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** `known` markets are already stored. Records what the one transaction would write. */
function target(known: number): IndexerTarget {
  const rows = [...Array(known).keys()].map(market).map((m) => ({
    market_id: m.id, market_address: m.market, amm_address: m.amm, yes_token_address: m.yes, no_token_address: m.no,
    oracle_adapter_address: ORACLE, created_block: '1', market_state: 'OPEN',
  }));
  const sql = Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');
    if (text.trim().startsWith('update markets_v2')) {
      updates.push({ text: text.replace(/\s+/g, ' ').trim(), values });
      return Promise.resolve([{ market_id: values.find((v) => typeof v === 'string' && v.length === 66) }]);
    }
    const result = text.includes('insert into sync_state') ? [{ last_block: '900000' }] : text.includes('from markets_v2') ? rows : [];
    return Object.assign(Promise.resolve(result), { text, values });
  }, {
    transaction: async (queries: { text: string; values: unknown[] }[]) => {
      for (const q of queries) committed.push(`${q.text.trim().split(/\s+/).slice(0, 3).join(' ')} ${q.values.filter((v) => typeof v === 'string').join(' ')}`);
    },
  });
  return {
    label: 'V2.1', chain: { ...arcTestnet, contracts: { multicall3: { address: MULTICALL } } }, rpcUrl: 'https://rpc.test.invalid', factory: FACTORY, router: ROUTER,
    deploymentBlock: 1n, createdEvent: 'MarketCreatedV2_1', syncId: 'test', otherSyncIds: [],
    abis: { factory: ARCSIGNAL_FACTORY_V2_1_ABI as Abi, market: ARCSIGNAL_MARKET_V2_1_ABI as Abi, oracle: SETTLEMENT_ORACLE_V2_1_ABI as Abi },
    sql: () => sql as never,
  };
}

/** One step, with pauses that are only written down. */
const step = (t: IndexerTarget) => indexNextBlocks(t, 10_000n, async (ms) => { order.push(`pause ${ms}`); });

function event(address: Address, abi: Abi, eventName: string, known: Record<string, unknown>): Log {
  const item = abi.find((x): x is AbiEvent => x.type === 'event' && x.name === eventName)!;
  const value = (p: { name?: string; type: string }) => known[p.name!] ?? (p.type === 'address' ? addr(1) : p.type === 'bytes32' ? pad('0x1', { size: 32 }) : p.type === 'string' ? 'x' : p.type === 'bool' ? true : /^uint(8|16|32)$/.test(p.type) ? 1 : 1n);
  const plain = item.inputs.filter((p) => !p.indexed);
  return {
    address,
    topics: encodeEventTopics({ abi: [item], eventName, args: Object.fromEntries(item.inputs.filter((p) => p.indexed).map((p) => [p.name, value(p)])) } as never) as Hex[],
    data: encodeAbiParameters(plain, plain.map(value) as never),
  };
}

describe('how many requests one step of the market index makes', () => {
  it('stays small, and below the contract limit of a log query, with 12 markets', async () => {
    const { body } = await step(target(12));
    expect(body).toMatchObject({ indexed: true, marketsHydrated: 12 });
    const queries = requests.filter((r) => r.method === 'eth_getLogs');
    expect(Math.max(...queries.map((q) => q.addresses.length))).toBeLessThanOrEqual(MAX_ADDRESSES);
    // 12 markets with 4 contracts each, the factory, the router, the oracle and the 3 registries.
    const asked = queries.flatMap((q) => q.addresses.map((a) => a.toLowerCase()));
    expect(asked).toHaveLength(54);
    expect(new Set(asked).size).toBe(54);
    expect(requests.length).toBeLessThanOrEqual(10);
  });

  it('pauses after every log query, because Arc refuses about five of them in a row', async () => {
    const { body } = await step(target(20));
    expect(body).toMatchObject({ indexed: true, marketsHydrated: 20 });
    const after = order.flatMap((what, i) => (what === 'eth_getLogs' ? [order[i + 1]] : []));
    expect(after.length).toBeGreaterThanOrEqual(5);
    // Half a second was enough when measured on 2026-12-29, a quarter was not.
    for (const next of after) expect(Number(/^pause (\d+)$/.exec(next)?.[1])).toBeGreaterThanOrEqual(500);
  });

  it('still checks every open market against its collateral in each step', async () => {
    await step(target(12));
    expect(committed.filter((q) => q.startsWith('insert into market_reconciliation_v2'))).toHaveLength(12);
    expect(committed.filter((q) => q.startsWith('insert into markets_v2'))).toHaveLength(12);
  });

  it('reads the contracts of a market created in the same blocks', async () => {
    const fresh = market(30);
    logs = [
      event(FACTORY, ARCSIGNAL_FACTORY_V2_1_ABI as Abi, 'MarketCreatedV2_1', { marketId: fresh.id, market: fresh.market, amm: fresh.amm }),
      event(fresh.market, ARCSIGNAL_MARKET_V2_1_ABI as Abi, 'MarketInitialized', { marketId: fresh.id, yesToken: fresh.yes, noToken: fresh.no }),
    ];
    const { body } = await step(target(1));
    expect(body).toMatchObject({ indexed: true, events: 2, marketsHydrated: 2 });
    const asked = requests.flatMap((r) => r.addresses.map((a) => a.toLowerCase()));
    for (const a of [fresh.market, fresh.amm, fresh.yes, fresh.no]) expect(asked).toContain(a.toLowerCase());
    expect(new Set(asked).size).toBe(asked.length);
  });

  it('says when the RPC refused because of its request limit, and does not ask again at once', async () => {
    refuse = (method) => (method === 'eth_getLogs' ? { code: -32005, message: 'rate limit exceeded' } : null);
    const { body, status } = await step(target(1));
    expect(status).toBe(500);
    expect(body).toMatchObject({ throttled: true, error: expect.any(String) });
    expect(requests.filter((r) => r.method === 'eth_getLogs')).toHaveLength(1);
  });

  it('does not call any other refusal a request limit', async () => {
    refuse = (method) => (method === 'eth_getLogs' ? { code: -32602, message: 'requested range too large' } : null);
    expect((await step(target(1))).body.throttled).toBeFalsy();
  });
});

describe('bringing single markets up to date', () => {
  const TX = pad('0x7', { size: 32 });
  it('writes the state one market has at the block of the action, with no log query', async () => {
    const report = await refreshMarkets(target(3), { market: market(1).market.toLowerCase(), txHash: TX });
    expect(report).toEqual({ known: true, updated: 1 });
    expect(requests.some((r) => r.method === 'eth_getLogs')).toBe(false);
    expect(requests.length).toBeLessThanOrEqual(5);
    expect(new Set(callBlocks)).toEqual(new Set([numberToHex(900_500)]));
    expect(updates).toHaveLength(1);
    expect(updates[0].values).toEqual(expect.arrayContaining([market(1).id, 'OPEN', 900_500n]));
  });
  it('never overwrites a newer state: the row must be from an older block', async () => {
    await refreshMarkets(target(1), { market: market(0).market, txHash: TX });
    expect(updates[0].text).toMatch(/where chain_id = \? and market_id = \? and updated_block < \? returning market_id$/);
    expect(updates[0].text).toMatch(/market_state = \?, oracle_state = \?, outcome = \?/);
  });
  it('without an action it reads every unfinished market at the newest block', async () => {
    expect(await refreshMarkets(target(4))).toEqual({ known: true, updated: 4 });
    expect(new Set(callBlocks)).toEqual(new Set([numberToHex(1_000_000)]));
    expect(requests.length).toBeLessThanOrEqual(6);
  });
  it('says when the site does not know the market yet, and writes nothing', async () => {
    expect(await refreshMarkets(target(1), { market: addr(0x9999), txHash: TX })).toEqual({ known: false, updated: 0 });
    expect(updates).toEqual([]);
  });
  it('fails instead of writing a state from another chain, or from before the action', async () => {
    receiptBlock = null;
    await expect(refreshMarkets(target(1), { market: market(0).market, txHash: TX })).rejects.toThrow();
    receiptBlock = 900_500;
    const other = target(1);
    await expect(refreshMarkets({ ...other, chain: { ...other.chain, id: 1 } }, { market: market(0).market, txHash: TX })).rejects.toThrow(/chain/i);
    expect(updates).toEqual([]);
  });
  it('an index step does not overwrite a row that a later block already wrote', () => {
    const source = readFileSync('src/lib/market-indexer.ts', 'utf8');
    const upsert = source.slice(source.indexOf('on conflict (chain_id, market_id) do update set'));
    expect(upsert.slice(0, upsert.indexOf('`'))).toMatch(/where markets_v2\.updated_block <= excluded\.updated_block\s*$/);
  });
});
