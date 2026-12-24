import { beforeEach, describe, expect, it, vi } from 'vitest';

const WALLET = '0x1111111111111111111111111111111111111111';
const MARKET = '0xcccccccccccccccccccccccccccccccccccccccc';
const marketRow = {
  market_id: `0x${'1'.repeat(64)}`, market_address: MARKET, amm_address: '0xdddddddddddddddddddddddddddddddddddddddd',
  yes_token_address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', no_token_address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  oracle_adapter_address: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', oracle_request_key: null, question: 'Will it rain?',
  market_state: 'RESOLVED', oracle_state: 'SETTLED', outcome: 'YES', close_time: 1000, trading_cutoff: 900, closed_early_at: null,
};

const state = { enabled: true, staleIndex: false, sqlCalls: 0 };
const multicall = vi.fn();

vi.mock('@/lib/contracts-v2_1', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get ARCSIGNAL_V2_1_ENABLED() { return state.enabled; },
}));
vi.mock('@/lib/contracts', () => ({
  arcChain: { id: 5042002 },
  publicClient: { multicall, getBlockNumber: async () => 10_000n },
}));
vi.mock('@/lib/db', () => ({
  getSql: () => (strings: TemplateStringsArray) => {
    state.sqlCalls += 1;
    const text = strings.join('?');
    if (text.includes('from markets_v2')) return Promise.resolve([marketRow]);
    if (text.includes('from sync_state')) {
      return Promise.resolve([{ last_block: state.staleIndex ? '1' : '9990', updated_at: new Date().toISOString() }]);
    }
    if (text.includes('from outcome_transfers_v2')) {
      return Promise.resolve([{ token_address: marketRow.yes_token_address, from_address: '0x0000000000000000000000000000000000000000', to_address: WALLET, amount: '8000000' }]);
    }
    return Promise.resolve([]);
  },
}));

async function call(address: string) {
  const { GET } = await import('@/app/api/portfolio/v2_1/route');
  return GET(new Request(`https://probex.test/api/portfolio/v2_1?address=${address}`));
}

describe('GET /api/portfolio/v2_1', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
    state.enabled = true; state.staleIndex = false; state.sqlCalls = 0;
  });

  it('rejects a missing or malformed address before touching the database', async () => {
    for (const bad of ['', '0x123', `${WALLET}ff`, "0x1';select 1"]) {
      const response = await call(encodeURIComponent(bad));
      expect(response.status).toBe(400);
    }
    expect(state.sqlCalls).toBe(0);
  });

  it('returns an empty list when V2.1 is not enabled', async () => {
    state.enabled = false;
    const response = await call(WALLET);
    expect(await response.json()).toMatchObject({ enabled: false, positions: [] });
    expect(state.sqlCalls).toBe(0);
  });

  it('builds a claimable position from indexed transfers', async () => {
    multicall.mockResolvedValue([{ status: 'success', result: [300n, 700n] }]);
    const response = await call(WALLET);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.source).toBe('neon');
    expect(body.positions).toHaveLength(1);
    expect(body.positions[0]).toMatchObject({
      question: 'Will it rain?', stage: 'resolved', outcome: 'YES',
      claim: { kind: 'winning', amountRaw: '8000000', payoutRaw: '8000000' },
    });
    expect(body.positions[0].no).toBeNull();
  });

  it('reads balances on chain when the index is stale', async () => {
    state.staleIndex = true;
    multicall
      .mockResolvedValueOnce([{ status: 'success', result: 5_000_000n }, { status: 'success', result: 2_000_000n }])
      .mockResolvedValueOnce([{ status: 'success', result: [1n, 1n] }])
      .mockResolvedValueOnce([
        { status: 'success', result: 2 }, { status: 'success', result: 4 }, { status: 'success', result: 2 },
      ]);
    const response = await call(WALLET);
    const body = await response.json();
    expect(body.source).toBe('arc-chain');
    expect(body.positions[0].stage).toBe('resolved');
    expect(body.positions[0].outcome).toBe('NO');
    // Chain says outcome NO: only the NO tokens win.
    expect(body.positions[0].claim).toMatchObject({ kind: 'winning', amountRaw: '2000000' });
  });

  it('never offers a claim for losing tokens only', async () => {
    state.staleIndex = true;
    multicall
      .mockResolvedValueOnce([{ status: 'success', result: 0n }, { status: 'success', result: 2_000_000n }])
      .mockResolvedValueOnce([{ status: 'success', result: [1n, 1n] }])
      .mockResolvedValueOnce([
        { status: 'success', result: 2 }, { status: 'success', result: 4 }, { status: 'success', result: 1 },
      ]);
    const body = await (await call(WALLET)).json();
    expect(body.positions[0].claim).toBeNull();
  });
});
