import { beforeEach, describe, expect, it, vi } from 'vitest';

const WALLET = '0xf9291cd2722b43d5a30aab251f2b6eff1a46b859';
const s = vi.hoisted(() => ({ rows: [] as unknown[], snapshot: vi.fn(), multicall: vi.fn() }));
vi.mock('@/lib/db', () => ({ getSql: () => async () => s.rows }));
vi.mock('@/lib/market-source', () => ({ getChainMarketSnapshot: s.snapshot }));
vi.mock('@/lib/indexed-markets', () => ({ getMarketIndexHealth: async () => ({ lastBlock: 1n, updatedAtMs: 0 }), isMarketIndexUsable: () => false }));
vi.mock('@/lib/contracts', () => ({
  publicClient: { multicall: s.multicall, getBlockNumber: async () => 79_000_000n },
  ARCSIGNAL_ADDRESS: '0x4f33115a18fe6a181be98610ddde3fab71efabed', ARCSIGNAL_ABI: [], CANCELLATION_REFUNDS_ENABLED: false, arcChain: { id: 5042002 },
}));
const { GET } = await import('@/app/api/portfolio/route');

const recent = { marketId: 'RECENT', category: 'CRYPTO', question: 'Recent?', resolutionTime: 2_000, followPool: 5_000_000n, fadePool: 0n, resolved: false, outcome: 'PENDING', status: 'OPEN' };
/** What the contract says about a market that is too old for the snapshot. */
const old = { marketId: 'OLD', category: 'CRYPTO', question: 'Old?', analysisJson: '{"prediction":"NO"}', resolutionTime: 1_000n, followPool: 4_000_000n, fadePool: 6_000_000n, resolved: true, outcome: 1 };
type Call = { functionName: string; args: string[] };
const stakes: Record<string, unknown> = { 'followStakes:OLD': 4_000_000n, 'fadeStakes:OLD': 0n, 'claimed:OLD': false, 'followStakes:RECENT': 1_000_000n, 'fadeStakes:RECENT': 0n, 'claimed:RECENT': false };
let broken: string | null;
const load = async () => (await GET(new Request(`https://probex.test/api/portfolio?address=${WALLET}`))).json();

beforeEach(() => {
  broken = null;
  s.rows = [{ market_id: 'OLD' }, { market_id: 'RECENT' }];
  s.snapshot.mockReset().mockResolvedValue({ source: 'arc-chain', complete: false, fetchedAt: 'now', markets: [recent] });
  s.multicall.mockReset().mockImplementation(async ({ contracts }: { contracts: Call[] }) => contracts.map(({ functionName, args }) => (args[0] === broken ? { status: 'failure' }
    : { status: 'success', result: functionName === 'getMarket' ? old : stakes[`${functionName}:${args[0]}`] })));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('old pool stakes while the index is out of date', () => {
  it('includes a win in a market that is older than the newest ones the site reads', async () => {
    const { source, positions } = await load();
    expect(source).toBe('arc-chain');
    expect(positions.map((p: { marketId: string }) => p.marketId).sort()).toEqual(['OLD', 'RECENT']);
    // Follow backed the AI's pick (NO) and won the whole 10 USDC pool.
    expect(positions.find((p: { marketId: string }) => p.marketId === 'OLD')).toMatchObject({
      side: 0, userWon: true, claimed: false, payout: 10, market: { question: 'Old?', resolutionTime: 1_000, followToken: 'NO', aiPick: 'NO' },
    });
  });
  it('asks the contract only about markets the newest ones do not cover', async () => {
    await load();
    const asked = s.multicall.mock.calls.flatMap(([q]) => (q.contracts as Call[]).filter((c) => c.functionName === 'getMarket').map((c) => c.args[0]));
    expect(asked).toEqual(['OLD']);
  });
  it('still shows the wallet\'s own markets when the newest ones cannot be read', async () => {
    s.snapshot.mockRejectedValue(new Error('timed out'));
    s.rows = [{ market_id: 'OLD' }];
    expect(await load()).toMatchObject({ complete: false, positions: [{ marketId: 'OLD', userWon: true }] });
  });
  it('says the list is not complete when one of them could not be read', async () => {
    broken = 'OLD';
    const { complete, positions } = await load();
    expect(complete).toBe(false);
    expect(positions).toHaveLength(1);
  });
});
