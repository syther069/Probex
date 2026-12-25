import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarketScope } from '@/lib/market-scope';

const WALLET = '0xD2D9e18483eCF90b799Ce31C5bbAcb28aC8fb7Ad';
const ROUTER = '0xBb8422502bE9160C77AfD72a865C4790A0C1EB44';
const ZERO = '0x0000000000000000000000000000000000000000';
const MARKET = '0x848Fb491e725653B7096C42B2e386B045bB624ff';
const YES = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const NO = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ID = `0x${'1'.repeat(64)}`;
const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const CLOSE = 4_000_000_000;

/** The index as the owner's last "Update site" left it: the market is still waiting for its result. */
const marketRow = {
  chain_id: '5042002', market_id: ID, market_address: MARKET, amm_address: '0xdddddddddddddddddddddddddddddddddddddddd', yes_token_address: YES, no_token_address: NO,
  collateral_address: ZERO, oracle_adapter_address: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', protocol_version: 2, metadata_schema_version: 1, category_id: 5, category_version: 1,
  oracle_policy_id: 2, oracle_policy_version: 1, fee_version: 1, close_time: String(CLOSE), liveness: '86400', void_after: String(CLOSE + 9), trading_cutoff: '3600', closed_early_at: null,
  terms_hash: ID, resolution_source_hash: ID, ancillary_data_hash: ID, metadata_uri: '', market_state: 'OPEN', oracle_state: 'NONE', outcome: null, oracle_request_key: null,
  resolution_requested_at: null, collateral_liability: '20000000', created_block: '10', updated_block: '1000', updated_at: '2026-12-25T08:00:00Z',
};
const boughtPayload = { market: MARKET, payer: WALLET, recipient: WALLET, yes: true, usdcIn: '10000000', pairs: '1', tokensOut: '13266830' };
const storedBuy = {
  event: { event_name: 'Bought', payload: boughtPayload, transaction_hash: hash(1), log_index: 27, block_number: '500' },
  transfer: { market_id: ID, token_address: YES, from_address: ROUTER, to_address: WALLET, amount: '13266830', transaction_hash: hash(1), log_index: 26, block_number: '500' },
};

type Chain = { yes: bigint; no: bigint; state: number; oracle: number; outcome: number; early: bigint; reserves: readonly [bigint, bigint]; block: bigint };
const s = vi.hoisted(() => ({
  chain: {} as Record<string, unknown>, reads: 0, lagging: 0, fail: false, events: [] as unknown[], transfers: [] as unknown[], markets: [] as unknown[],
  getLogs: vi.fn(), readTrade: vi.fn(), getBlock: vi.fn(), waits: 0,
}));
const chain = () => s.chain as unknown as Chain;
vi.mock('next/cache', () => ({ unstable_cache: (load: unknown) => load }));
vi.mock('@/lib/market-index-targets', () => ({ indexTarget: () => ({ chain: { id: 5042002 } }) }));
vi.mock('@/lib/trade-records', () => ({ readTrade: s.readTrade }));
vi.mock('@/lib/router-trades', () => ({
  PIECE_BLOCKS: 10_000n,
  networkClient: () => ({
    getLogs: s.getLogs, getBlock: s.getBlock,
    multicall: async ({ contracts }: { contracts: { functionName: string; address: string; args?: unknown[] }[] }) => {
      s.reads += 1;
      if (s.fail) throw new Error('429');
      const late = s.lagging > 0; if (late) s.lagging -= 1;
      const c = chain();
      return contracts.map(({ functionName, address }) => {
        const result = functionName === 'getBlockNumber' ? (late ? 400n : c.block)
          : functionName === 'balanceOf' ? (late ? 0n : address === YES ? c.yes : c.no)
          : functionName === 'marketState' ? c.state : functionName === 'oracleState' ? c.oracle : functionName === 'outcome' ? c.outcome
          : functionName === 'closedEarlyAt' ? c.early : functionName === 'reserves' ? c.reserves : functionName === 'oracleRequestKey' ? hash(7)
          : { proposedAt: 1_000n, liveness: 60n };
        return { status: 'success', result };
      });
    },
  }),
}));
const { loadWalletPortfolio } = await import('@/lib/wallet-portfolio');

const scope = {
  network: 'testnet', chainId: 5042002, version: 'v2_1', enabled: true, live: true,
  sql: () => (strings: TemplateStringsArray) => {
    const text = strings.join('?');
    if (text.includes('from markets_v2')) return Promise.resolve(s.markets);
    if (text.includes('from sync_state')) return Promise.resolve([{ last_block: '1000' }]);
    if (text.includes('from indexed_events_v2')) return Promise.resolve(s.events);
    if (text.includes('from outcome_transfers_v2')) return Promise.resolve(s.transfers);
    if (text.includes('from markets_index')) return Promise.resolve([{ market_id: ID, question: 'Will the Fed cut rates?', analysis_json: null, category: 'ECONOMICS' }]);
    return Promise.resolve([]);
  },
} as unknown as MarketScope;
const load = (hashes: string[] = []) => loadWalletPortfolio(scope, WALLET, { hashes: hashes as `0x${string}`[], wait: async () => { s.waits += 1; } });

beforeEach(() => {
  s.chain = { yes: 13_266_830n, no: 0n, state: 0, oracle: 0, outcome: 0, early: 0n, reserves: [5_000_000n, 15_000_000n], block: 2_000n };
  Object.assign(s, { reads: 0, lagging: 0, fail: false, waits: 0, events: [storedBuy.event], transfers: [storedBuy.transfer], markets: [marketRow] });
  s.getLogs.mockReset().mockResolvedValue([]);
  s.readTrade.mockReset().mockResolvedValue({ status: 'pending' });
  s.getBlock.mockReset().mockResolvedValue({ timestamp: 1_796_810_521n });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('loadWalletPortfolio', () => {
  it('shows an open position with the Markets page\'s question and category, its cost and its value', async () => {
    const { source, complete, positions, history, unsaved } = await load();
    expect({ source, complete, unsaved }).toEqual({ source: 'arc-chain', complete: true, unsaved: [] });
    expect(positions).toHaveLength(1);
    expect(positions[0]).toMatchObject({
      question: 'Will the Fed cut rates?', stage: 'trading', claim: null, yesPriceMicro: '750000', no: null,
      yes: { tokensRaw: '13266830', valueRaw: '9950122', costRaw: '10000000', pnlRaw: '-49878', avgPriceMicro: '753759' },
      facts: { question: 'Will the Fed cut rates?', category: 'ECONOMICS', closeTime: CLOSE, resolved: false, status: 'OPEN', result: null },
    });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ status: 'open', paidRaw: '10000000', firstAt: 1_796_810_521, facts: { category: 'ECONOMICS' } });
    // One request to Arc for every market together.
    expect(s.reads).toBe(1); expect(s.getLogs).not.toHaveBeenCalled();
  });

  it('offers a win as soon as the chain has the result, while the index still says the market is open', async () => {
    Object.assign(s.chain, { state: 2, oracle: 4, outcome: 1 });
    const { positions, history } = await load();
    expect(positions[0]).toMatchObject({ stage: 'resolved', outcome: 'YES', claim: { kind: 'winning', amountRaw: '13266830', payoutRaw: '13266830' }, facts: { resolved: true, status: 'RESOLVED', result: 'YES' } });
    expect(history[0]).toMatchObject({ status: 'won', result: 'YES', pnlRaw: '3266830' });
  });

  it('offers a refund on a cancelled market, and nothing on a lost one', async () => {
    Object.assign(s.chain, { state: 3, oracle: 4, outcome: 3 });
    expect((await load()).positions[0]).toMatchObject({ claim: { kind: 'voided', payoutRaw: '6633415' }, yes: { valueRaw: '6633415' }, facts: { result: 'CANCELLED' } });
    Object.assign(s.chain, { state: 2, oracle: 4, outcome: 2 });
    const lost = await load();
    expect(lost.positions[0].claim).toBeNull(); expect(lost.history[0]).toMatchObject({ status: 'lost', pnlRaw: '-10000000' });
  });

  it('keeps a claimed market in the history, though the wallet holds nothing any more', async () => {
    Object.assign(s.chain, { yes: 0n, state: 2, oracle: 4, outcome: 1 });
    s.events = [storedBuy.event, { event_name: 'WinningsRedeemed', payload: { marketId: ID, account: WALLET, outcome: 1, amount: '13266830' }, transaction_hash: hash(2), log_index: 3, block_number: '1500' }];
    s.transfers = [storedBuy.transfer, { ...storedBuy.transfer, from_address: WALLET, to_address: ZERO, transaction_hash: hash(2), log_index: 2, block_number: '1500' }];
    const { positions, history } = await load();
    expect(positions).toEqual([]);
    expect(history[0]).toMatchObject({ status: 'claimed', receivedRaw: '13266830', pnlRaw: '3266830', trades: [{ kind: 'buy' }, { kind: 'claim', hash: hash(2) }] });
  });

  describe('when the index is a little behind', () => {
    const receipt = {
      status: 'ok',
      record: {
        hash: hash(3), blockNumber: 1_900n, at: 1_800_000_000,
        events: [{ contractAddress: ROUTER, transactionHash: hash(3), logIndex: 5, blockNumber: 1_900n, blockHash: hash(9), eventName: 'Bought', payload: JSON.stringify({ ...boughtPayload, usdcIn: '5000000', tokensOut: '6000000' }) }],
        transfers: [{ marketId: ID, tokenAddress: YES, transactionHash: hash(3), logIndex: 4, blockNumber: 1_900n, from: ROUTER, to: WALLET, amount: 6_000_000n }],
      },
    };

    it('adds a trade the browser just made and nobody has saved, read from its receipt', async () => {
      s.readTrade.mockResolvedValue(receipt); chain().yes = 19_266_830n;
      const { history, positions, unsaved } = await load([hash(3)]);
      expect(history[0]).toMatchObject({ known: true, paidRaw: '15000000', lastAt: 1_800_000_000, trades: [{ hash: hash(1) }, { hash: hash(3) }] });
      expect(positions[0].yes).toMatchObject({ tokensRaw: '19266830', costRaw: '15000000' });
      expect(unsaved).toEqual([hash(3)]);
      expect(s.getLogs).not.toHaveBeenCalled();
    });

    it('counts it once when the index has it too', async () => {
      s.readTrade.mockResolvedValue({ ...receipt, record: { ...receipt.record, hash: hash(1), events: [], transfers: [{ ...receipt.record.transfers[0], transactionHash: hash(1), logIndex: 26, amount: 13_266_830n }] } });
      expect((await load([hash(1)])).history[0]).toMatchObject({ known: true, paidRaw: '10000000', trades: [{}] });
    });

    it('finds a trade made on another device by the tokens it moved', async () => {
      chain().yes = 19_266_830n;
      s.getLogs.mockResolvedValue([{ address: YES, args: { from: ROUTER, to: WALLET, value: 6_000_000n }, transactionHash: hash(3), logIndex: 4, blockNumber: 1_900n }]);
      s.readTrade.mockResolvedValue(receipt);
      const { history, unsaved } = await load();
      expect(s.getLogs).toHaveBeenCalledTimes(1);
      expect(s.getLogs.mock.calls[0][0]).toMatchObject({ address: [YES, NO], fromBlock: 1_001n, toBlock: 2_000n });
      expect(history[0]).toMatchObject({ known: true, paidRaw: '15000000' }); expect(unsaved).toEqual([hash(3)]);
    });

    it('says the cost is unknown when the missing trade cannot be found, and still shows the tokens', async () => {
      chain().yes = 19_266_830n; s.getLogs.mockRejectedValue(new Error('429'));
      const { history, positions } = await load();
      expect(history[0]).toMatchObject({ known: false, paidRaw: null, pnlRaw: null });
      expect(positions[0].yes).toMatchObject({ tokensRaw: '19266830', costRaw: null, pnlRaw: null, avgPriceMicro: null });
    });

    it('does not search again for tokens a plain transfer brought: the stored rows add up', async () => {
      s.events = [];
      expect((await load()).history[0]).toMatchObject({ known: false, trades: [{ kind: 'received' }] });
      expect(s.getLogs).not.toHaveBeenCalled();
    });

    it('asks Arc for at most 6 pieces of 10,000 blocks, the newest ones', async () => {
      Object.assign(s.chain, { yes: 1n * 10n ** 9n, block: 900_000n });
      await load();
      expect(s.getLogs).toHaveBeenCalledTimes(6);
      const ranges = s.getLogs.mock.calls.map(([q]) => [q.fromBlock, q.toBlock] as [bigint, bigint]).sort((a, b) => Number(a[0] - b[0]));
      expect(ranges[0][0]).toBe(840_001n); expect(ranges.at(-1)![1]).toBe(900_000n);
      for (const [from, to] of ranges) expect(to - from).toBeLessThan(10_000n);
    });

    it('waits for a node that has not seen the newest stored trade, instead of showing the old balance', async () => {
      s.lagging = 2;
      expect((await load()).positions[0].yes?.tokensRaw).toBe('13266830');
      expect(s.reads).toBe(3); expect(s.waits).toBe(2);
    });
  });

  it('without the chain: the stored tokens, said to be from the index, and no claim', async () => {
    s.fail = true; s.markets = [{ ...marketRow, market_state: 'RESOLVED', oracle_state: 'SETTLED', outcome: 'YES' }];
    const { source, complete, positions, history } = await load();
    expect({ source, complete }).toEqual({ source: 'index', complete: false });
    expect(positions[0]).toMatchObject({ claim: null, yes: { tokensRaw: '13266830' } });
    expect(history[0].paidRaw).toBe('10000000');
  });

  it('leaves out crumbs, and markets the wallet never touched', async () => {
    Object.assign(s.chain, { yes: 9_999n }); s.events = []; s.transfers = [];
    expect(await load()).toMatchObject({ positions: [], history: [] });
  });

  it('says when a proposed result can still be disputed', async () => {
    Object.assign(s.chain, { state: 1, oracle: 2 });
    expect((await load()).positions[0]).toMatchObject({ stage: 'proposed', disputeDeadline: 1_060 });
  });
});
