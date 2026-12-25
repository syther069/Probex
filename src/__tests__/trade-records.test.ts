import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, formatLog, TransactionReceiptNotFoundError, type Abi, type AbiEvent, type Hash, type PublicClient, type RpcLog } from 'viem';
import fixture from './fixtures/fomc-buy-testnet.json';
import { ARCSIGNAL_FACTORY_V2_1_ABI, ARCSIGNAL_MARKET_V2_1_ABI, SETTLEMENT_ORACLE_V2_1_ABI } from '@/lib/contracts-v2_1';
import type { IndexerTarget } from '@/lib/market-indexer';
import { readTrade, saveTrade } from '@/lib/trade-records';

const HASH = fixture.events[0].transaction_hash as Hash;
const MARKET = '0x848Fb491e725653B7096C42B2e386B045bB624ff';
const FAKE = '0x9999999999999999999999999999999999999999';
const WALLET = '0xD2D9e18483eCF90b799Ce31C5bbAcb28aC8fb7Ad';
const MARKET_ID = fixture.transfers[0].market_id as Hash;
const target = {
  label: 'V2.1', chain: { id: 5042002 }, factory: '0x46f34037823fF79a7dcA49E0C219eb95a4d9A6B2', router: '0xBb8422502bE9160C77AfD72a865C4790A0C1EB44',
  abis: { factory: ARCSIGNAL_FACTORY_V2_1_ABI as Abi, market: ARCSIGNAL_MARKET_V2_1_ABI as Abi, oracle: SETTLEMENT_ORACLE_V2_1_ABI as Abi },
} as unknown as IndexerTarget;

const realLogs = () => (fixture.logs as unknown as RpcLog[]).map((log) => formatLog(log));
/** What the market, its factory and the fee controller answer on chain. */
const answers: Record<string, unknown> = {
  marketId: MARKET_ID, amm: '0x4D45135E8aa3e6979688a4a1F780BEfdd2602FaD',
  yesToken: '0xeEd81C7418466Fd30DeD4D0aD10DE9a74Fd8Bac9', noToken: '0x8c378C807339750DC229B52472e3ef1C466DD135',
  feeController: '0x40966ba84C684cf3C36cD48c8613472c42f13423',
};
type Call = { address: string; functionName: string; args?: unknown[] };
function client(input: { logs?: ReturnType<typeof realLogs>; status?: 'success' | 'reverted'; missing?: number; chainId?: number } = {}) {
  let missing = input.missing ?? 0;
  return {
    getChainId: async () => input.chainId ?? 5042002,
    getTransactionReceipt: vi.fn(async ({ hash }: { hash: Hash }) => {
      if (missing-- > 0) throw new TransactionReceiptNotFoundError({ hash });
      return { status: input.status ?? 'success', transactionHash: hash, blockNumber: 76406037n, logs: input.logs ?? realLogs() };
    }),
    multicall: vi.fn(async ({ contracts }: { contracts: Call[] }) => contracts.map((c) => (c.functionName === 'isRegisteredMarket'
      ? { status: 'success', result: String(c.args![0]).toLowerCase() === MARKET.toLowerCase() }
      : { status: 'success', result: answers[c.functionName] }))),
  };
}
const read = (c: ReturnType<typeof client>) => readTrade(c as unknown as PublicClient, target, HASH, { wait: async () => undefined });

/** A log as a contract at `address` would emit it. */
function marketLog(address: string, eventName: string, args: Record<string, unknown>, logIndex = 3) {
  const abi = ARCSIGNAL_MARKET_V2_1_ABI as Abi;
  const event = abi.find((item): item is AbiEvent => item.type === 'event' && item.name === eventName)!;
  const data = event.inputs.filter((i) => !i.indexed) as { name: string; type: string }[];
  return {
    ...realLogs()[0], address: address.toLowerCase() as Hash, logIndex,
    topics: encodeEventTopics({ abi, eventName, args } as never) as never,
    data: encodeAbiParameters(data, data.map((i) => args[i.name]) as never),
  } as ReturnType<typeof realLogs>[number];
}

describe('readTrade', () => {
  it('gives exactly the rows the indexer stored for the first real buy, spelled the same way', async () => {
    const reading = await read(client());
    if (reading.status !== 'ok') throw new Error(reading.status);
    expect(reading.record.events.map((e) => ({ ...e, payload: JSON.parse(e.payload) }))).toEqual(fixture.events.map((e) => ({
      contractAddress: e.contract_address, transactionHash: e.transaction_hash, logIndex: e.log_index, blockNumber: BigInt(e.block_number),
      blockHash: e.block_hash, eventName: e.event_name, payload: e.payload,
    })));
    expect(reading.record.transfers).toEqual(fixture.transfers.map((t) => ({
      marketId: t.market_id, tokenAddress: t.token_address, transactionHash: t.transaction_hash, logIndex: t.log_index,
      blockNumber: BigInt(t.block_number), from: t.from_address, to: t.to_address, amount: BigInt(t.amount),
    })));
    expect(reading.record).toMatchObject({ hash: HASH, blockNumber: 76406037n, at: 1796810521 });
  });

  it('reads a claim sent straight to the market', async () => {
    const logs = [marketLog(MARKET, 'WinningsRedeemed', { marketId: MARKET_ID, account: WALLET, outcome: 1, amount: 13_266_830n })];
    const reading = await read(client({ logs }));
    if (reading.status !== 'ok') throw new Error(reading.status);
    expect(reading.record.events).toHaveLength(1);
    expect(JSON.parse(reading.record.events[0].payload)).toEqual({ marketId: MARKET_ID, account: WALLET, outcome: 1, amount: '13266830' });
  });

  it('refuses the same event from a contract the Probex factory does not know', async () => {
    const logs = [marketLog(FAKE, 'WinningsRedeemed', { marketId: MARKET_ID, account: WALLET, outcome: 1, amount: 9_000_000n })];
    expect(await read(client({ logs }))).toMatchObject({ status: 'refused' });
  });

  it('refuses a router event from any address but the router', async () => {
    const logs = realLogs().map((log) => (log.address === target.router!.toLowerCase() ? { ...log, address: FAKE as Hash } : log)).filter((log) => log.address === FAKE);
    expect(await read(client({ logs }))).toMatchObject({ status: 'refused' });
  });

  it('refuses a transaction that failed, and one that has nothing to do with Probex', async () => {
    expect(await read(client({ status: 'reverted' }))).toMatchObject({ status: 'refused' });
    const c = client({ logs: realLogs().slice(0, 1) });
    expect(await read(c)).toMatchObject({ status: 'refused' });
    expect(c.multicall).not.toHaveBeenCalled();
  });

  it('waits a moment for a receipt the node does not have yet, then says so', async () => {
    expect((await read(client({ missing: 2 }))).status).toBe('ok');
    expect(await read(client({ missing: 9 }))).toEqual({ status: 'pending' });
  });

  it('reads nothing from a node on another chain', async () => {
    const c = client({ chainId: 5042 });
    await expect(read(c)).rejects.toThrow(/chain/i);
    expect(c.getTransactionReceipt).not.toHaveBeenCalled();
  });

  it('does not take a failed check of the factory for "not a Probex market"', async () => {
    const c = client();
    c.multicall.mockResolvedValue([]);
    await expect(read(c)).rejects.toThrow();
  });
});

describe('saveTrade', () => {
  const sent: { text: string; values: unknown[] }[] = [];
  const sql = Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => { const q = { text: strings.join('?').replace(/\s+/g, ' '), values }; return q; }, {
    transaction: vi.fn(async (queries: { text: string; values: unknown[] }[]) => { sent.push(...queries); }),
  });
  beforeEach(() => { sent.length = 0; });

  it('writes both tables in one transaction, with the indexer\'s keys, and never overwrites', async () => {
    const reading = await read(client());
    if (reading.status !== 'ok') throw new Error(reading.status);
    await saveTrade(sql as never, 5042002n, reading.record);
    expect(sql.transaction).toHaveBeenCalledOnce();
    expect(sent.filter((q) => q.text.includes('insert into indexed_events_v2'))).toHaveLength(10);
    expect(sent.filter((q) => q.text.includes('insert into outcome_transfers_v2'))).toHaveLength(5);
    for (const q of sent) {
      expect(q.text).toMatch(/on conflict \(chain_id, (contract|token)_address, transaction_hash, log_index\) do nothing/);
      expect(q.text).not.toMatch(/update|delete/i);
      expect(q.values[0]).toBe(5042002n);
    }
  });
});
