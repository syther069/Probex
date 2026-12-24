import { beforeEach, describe, expect, it, vi } from 'vitest';

const WALLET = '0x1111111111111111111111111111111111111111';
const MARKET = '0xcccccccccccccccccccccccccccccccccccccccc';
const row = {
  market_id: `0x${'1'.repeat(64)}`, market_address: MARKET, amm_address: '0xdddddddddddddddddddddddddddddddddddddddd',
  yes_token_address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', no_token_address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  oracle_adapter_address: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', oracle_request_key: null, question: 'Will it rain?',
  market_state: 'OPEN', oracle_state: 'NONE', outcome: null, close_time: 4_000_000_000, trading_cutoff: 900, closed_early_at: null,
};
const s = vi.hoisted(() => ({
  live: true, enabled: true, sync: [] as unknown[], events: [] as unknown[], markets: [] as unknown[], sql: [] as { text: string; values: unknown[] }[],
  multicall: vi.fn(), tradesAfter: vi.fn(), networks: [] as string[],
}));
vi.mock('@/lib/market-scope', () => ({
  marketScope: (network: string) => ({
    network, chainId: 5042, version: 'v3', live: s.live, enabled: s.enabled,
    sql: () => (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?');
      s.sql.push({ text, values });
      if (text.includes('from markets_v2')) return Promise.resolve(s.markets);
      if (text.includes('from sync_state')) return Promise.resolve(s.sync);
      if (text.includes('from indexed_events_v2')) return Promise.resolve(s.events);
      return Promise.resolve([]);
    },
  }),
}));
vi.mock('@/lib/router-trades', () => ({
  networkClient: (network: string) => { s.networks.push(network); return { multicall: s.multicall, getBlockNumber: async () => 500_000n }; },
  tradesAfter: s.tradesAfter,
}));
// The build network's client must not be used for a V3 network.
vi.mock('@/lib/contracts', async (original) => ({ ...await original<object>(), publicClient: { multicall: () => { throw new Error('build network client'); } } }));
const { GET } = await import('@/app/api/portfolio/v2_1/route');

const bought = (usdcIn: string) => ({ market: MARKET, payer: WALLET, recipient: WALLET, yes: true, usdcIn, tokensOut: '19000000' });
const ok = (result: unknown) => ({ status: 'success', result });
const call = async () => (await GET(new Request(`https://probex.test/api/portfolio/v2_1?address=${WALLET}&network=mainnet`))).json();
/** Balances, then reserves, then marketState / oracleState / outcome. */
const chain = (yes: bigint, no: bigint, state: [number, number, number]) => s.multicall.mockReset()
  .mockResolvedValueOnce([ok(yes), ok(no)]).mockResolvedValueOnce([ok([50n, 50n])]).mockResolvedValueOnce(state.map(ok)).mockResolvedValue([]);

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'mainnet');
  s.markets = [row]; s.live = true; s.enabled = true; s.sql = []; s.networks = []; s.events = [{ event_name: 'Bought', payload: bought('4000000'), block_number: '900' }];
  s.sync = [{ last_block: '1000', updated_at: '2026-12-20T00:00:00Z' }];
  s.tradesAfter.mockReset().mockResolvedValue([]);
  chain(20_000_000n, 0n, [0, 0, 0]);
});

describe('the portfolio on a V3 network', () => {
  it('reads that network, and adds the trades the index has not read', async () => {
    s.tradesAfter.mockResolvedValue([{ eventName: 'Bought', block: 2_000, payload: bought('3000000') }]);
    const { source, positions } = await call();
    expect(source).toBe('arc-chain'); expect(s.networks).toEqual(['mainnet']);
    expect(s.tradesAfter).toHaveBeenCalledWith('mainnet', 1_000);
    expect(s.sql.find((q) => q.text.includes('from sync_state'))!.values).toEqual(['arc-v3:5042']);
    // 20 tokens at 0.50, bought for 4 + 3 USDC.
    expect(positions[0].yes).toEqual({ tokensRaw: '20000000', valueRaw: '10000000', costRaw: '7000000', pnlRaw: '3000000' });
  });
  it.each([
    ['too far behind', () => { s.tradesAfter.mockResolvedValue(null); }],
    ['Arc refuses the log read', () => { s.tradesAfter.mockRejectedValue(new Error('429')); }],
    ['never read anything', () => { s.sync = []; }],
  ])('shows the position without a cost when the index is %s', async (_name, set) => {
    set();
    expect((await call()).positions[0].yes).toMatchObject({ tokensRaw: '20000000', valueRaw: '10000000', costRaw: null, pnlRaw: null });
  });
  it('reads tokens from Arc even just after an index update, so a new buy is not missing', async () => {
    s.sync = [{ last_block: '499999', updated_at: new Date().toISOString() }];
    expect(await call()).toMatchObject({ source: 'arc-chain', complete: true, positions: [{ yes: { tokensRaw: '20000000' } }] });
  });
  it('does not count a trade twice when the index moves on during the request', async () => {
    s.events = [...s.events, { event_name: 'Bought', payload: bought('3000000'), block_number: '2000' }];
    s.tradesAfter.mockResolvedValue([{ eventName: 'Bought', block: 2_000, payload: bought('3000000') }]);
    expect((await call()).positions[0].yes.costRaw).toBe('7000000');
  });
  it('leaves out what a sale leaves behind, but nothing worth a cent', async () => {
    chain(9_999n, 0n, [0, 0, 0]); expect((await call()).positions).toEqual([]);
    chain(10_000n, 3n, [0, 0, 0]); expect((await call()).positions[0]).toMatchObject({ yes: { tokensRaw: '10000' }, no: null });
  });
  it('says so when a market could not be read', async () => {
    s.markets = [row, { ...row, market_id: `0x${'2'.repeat(64)}` }];
    s.multicall.mockReset().mockResolvedValueOnce([ok(20_000_000n), ok(0n), { status: 'failure' }, ok(0n)])
      .mockResolvedValueOnce([ok([50n, 50n])]).mockResolvedValueOnce([0, 0, 0].map(ok)).mockResolvedValue([]);
    const body = await call(); expect(body.complete).toBe(false); expect(body.positions).toHaveLength(1);
  });
  it('offers a claim as soon as the chain has the result, whatever the index says', async () => {
    chain(20_000_000n, 5_000_000n, [2, 4, 1]);
    expect((await call()).positions[0].claim).toMatchObject({ kind: 'winning', payoutRaw: '20000000' });
    chain(20_000_000n, 5_000_000n, [3, 4, 3]);
    expect((await call()).positions[0].claim).toMatchObject({ kind: 'voided', payoutRaw: '12500000' });
  });
  it('counts the loss on a cancelled market: each token is worth the half USDC it pays', async () => {
    s.events = [{ event_name: 'Bought', payload: bought('14000000'), block_number: '900' }];
    chain(20_000_000n, 0n, [3, 4, 3]);
    expect((await call()).positions[0].yes).toMatchObject({ valueRaw: '10000000', costRaw: '14000000', pnlRaw: '-4000000' });
  });
  it('looks first at the markets this wallet has held, so an old claim is never cut off', async () => {
    await call();
    const markets = s.sql.find((q) => q.text.includes('from markets_v2'))!;
    expect(markets.text.replace(/\s+/g, ' ')).toMatch(/order by exists \( select 1 from outcome_transfers_v2 t .* lower\(t\.to_address\) = \? \) desc, m\.created_block desc limit \?/);
    expect(markets.values).toContain(WALLET);
  });
  it('gives nothing in prelaunch or before the contracts are set, and reads nothing', async () => {
    s.live = false; expect(await call()).toMatchObject({ enabled: false, positions: [] });
    s.live = true; s.enabled = false; expect(await call()).toMatchObject({ enabled: false, positions: [] });
    expect(s.sql).toEqual([]); expect(s.multicall).not.toHaveBeenCalled();
  });
});
