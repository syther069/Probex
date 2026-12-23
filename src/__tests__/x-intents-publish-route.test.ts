import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The network is read at import time; the publish route only runs on testnet.
vi.hoisted(() => { process.env.NEXT_PUBLIC_ARC_NETWORK = 'testnet'; });

// Mocked viem clients: no chain access, no signing, no database.
const reads = vi.hoisted(() => ({ handler: (_: { functionName: string; args?: unknown[] }) => 0n as unknown }));
const publicClient = vi.hoisted(() => ({
  getChainId: vi.fn(),
  readContract: vi.fn((req: { functionName: string; args?: unknown[] }) => Promise.resolve(reads.handler(req))),
  simulateContract: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
}));
const walletClient = vi.hoisted(() => ({ writeContract: vi.fn() }));
const store = vi.hoisted(() => ({
  approvedIntentsToPublish: vi.fn(), markIntentsFailedEach: vi.fn(), livePriceIntents: vi.fn(),
  markIntentsFailed: vi.fn(), markIntentsPublished: vi.fn(), ladderMembers: vi.fn(),
}));

vi.mock('viem', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createPublicClient: () => publicClient,
  createWalletClient: () => walletClient,
  http: () => ({}),
}));
vi.mock('viem/accounts', () => ({ privateKeyToAccount: () => ({ address: '0x00000000000000000000000000000000000000aa' }) }));
vi.mock('@/lib/cron-auth', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authorizeCronRequest: () => ({ ok: true, secret: 's', network: 'testnet' }),
}));
vi.mock('@/lib/v2-creation-target', () => ({ creationTarget: () => ({ generation: 'v2.1', address: '0x00000000000000000000000000000000000000f1', timing: vi.fn() }) }));
vi.mock('@/lib/v2-settlement-readiness', async (importOriginal) => ({
  ...(await importOriginal<object>()), checkV2SettlementReady: async () => ({ ready: true }),
}));
vi.mock('@/lib/x-intents-store', () => store);
vi.mock('@/lib/indexed-markets', () => ({ upsertGeneratedMarketIndex: vi.fn() }));
vi.mock('@/lib/market-source', () => ({ clearChainMarketSnapshotCache: vi.fn() }));
vi.mock('@/lib/markets', () => ({ clearMarketCache: vi.fn() }));

import { GET, maxDuration } from '@/app/api/cron/x-intents-publish/route';
import { arcChain } from '@/lib/contracts';

const T0 = new Date('2026-12-08T12:00:00Z');
const row = {
  id: '11111111-2222-3333-4444-555555555555', ladderId: null, ladderStep: null, kind: 'event', status: 'approved',
};
const env = { ...process.env };


function reads_(over: Partial<Record<string, unknown>>) {
  const values: Record<string, unknown> = {
    MARKET_CREATOR_ROLE: '0x' + '11'.repeat(32), hasRole: true,
    MIN_INITIAL_LIQUIDITY: 1_000n, maxInitialLiquidity: 1_000_000_000n,
    balanceOf: 100_000_000n, allowance: 0n, marketById: '0x' + '0'.repeat(40), ...over,
  };
  reads.handler = ({ functionName }) => {
    if (!(functionName in values)) throw new Error(`unexpected read ${functionName}`);
    const v = values[functionName];
    return typeof v === 'function' ? (v as () => unknown)() : v;
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  Object.assign(process.env, {
    ENABLE_X_INTENTS: 'true', RESOLVER_PRIVATE_KEY: '0x' + 'ab'.repeat(32), X_INTENTS_INITIAL_LIQUIDITY_USDC: '5',
  });
  publicClient.getChainId.mockResolvedValue(arcChain.id);
  publicClient.readContract.mockClear();
  publicClient.simulateContract.mockClear();
  publicClient.waitForTransactionReceipt.mockClear();
  walletClient.writeContract.mockReset();
  store.approvedIntentsToPublish.mockReset();
  store.markIntentsFailedEach.mockReset();
  store.markIntentsFailedEach.mockImplementation(async (_c: number, e: unknown[]) => e.length);
  store.approvedIntentsToPublish.mockResolvedValue([row]);
  store.livePriceIntents.mockReset();
  store.livePriceIntents.mockResolvedValue([]);
  store.markIntentsFailed.mockReset();
  store.markIntentsFailed.mockImplementation(async (_c: number, ids: string[]) => ids.length);
  store.markIntentsPublished.mockReset();
  store.markIntentsPublished.mockImplementation(async (_c: number, e: unknown[]) => e.length);
  store.ladderMembers.mockReset();
  store.ladderMembers.mockResolvedValue(new Map());
});
afterEach(() => { vi.useRealTimers(); process.env = { ...env }; });

const call = () => GET(new Request('http://localhost/api/cron/x-intents-publish'));

describe('x-intents publish route: liquidity limits come from the factory', () => {
  it('refuses when the configured liquidity is above the on-chain max, and touches nothing', async () => {
    reads_({ maxInitialLiquidity: 2_000_000n });
    const res = await call();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain('maxInitialLiquidity');
    expect(store.approvedIntentsToPublish).not.toHaveBeenCalled();
    expect(walletClient.writeContract).not.toHaveBeenCalled();
    expect(store.markIntentsFailed).not.toHaveBeenCalled();
  });

  it('reads both limits exactly once per run', async () => {
    reads_({ allowance: 100_000_000n, balanceOf: 0n });
    await call();
    const names = publicClient.readContract.mock.calls.map((c) => c[0].functionName);
    expect(names.filter((n) => n === 'maxInitialLiquidity')).toHaveLength(1);
    expect(names.filter((n) => n === 'MIN_INITIAL_LIQUIDITY')).toHaveLength(1);
  });
});

describe('x-intents publish route: time budget around approve + create', () => {
  it('runs on a 120 s budget so approve + create (60 s) can start', () => {
    expect(maxDuration).toBe(120);
  });

  it('stops before approve when two receipt waits no longer fit, leaving the unit approved', async () => {
    // The allowance is short and the funding read takes 70 s of the 120 s: 70 + 60 > 120, so no approve and no create.
    reads_({ allowance: 0n, balanceOf: () => { vi.setSystemTime(new Date(T0.getTime() + 70_000)); return 100_000_000n; } });
    const res = await call();
    const body = await res.json();
    expect(body.results).toEqual([{ status: 'skipped', intentIds: [row.id], reason: 'time budget: next run' }]);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
    expect(publicClient.waitForTransactionReceipt).not.toHaveBeenCalled();
    expect(store.markIntentsFailed).not.toHaveBeenCalled();
    expect(store.markIntentsPublished).not.toHaveBeenCalled();
  });

  it('an approve that is not confirmed skips that unit only: no 500, the rows stay approved', async () => {
    reads_({ allowance: 0n, balanceOf: 100_000_000n });
    walletClient.writeContract.mockResolvedValueOnce('0xapprove');
    publicClient.waitForTransactionReceipt.mockRejectedValueOnce(new Error('timed out waiting for the receipt'));
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.results).toHaveLength(1);
    expect(body.results[0]).toMatchObject({ status: 'skipped', intentIds: [row.id] });
    expect(body.results[0].reason).toContain('approve not confirmed');
    expect(store.markIntentsFailed).not.toHaveBeenCalled();
    expect(publicClient.simulateContract).not.toHaveBeenCalled();
  });

  it('does not start a unit at all once even create alone cannot fit', async () => {
    reads_({ allowance: 100_000_000n, balanceOf: 100_000_000n });
    store.approvedIntentsToPublish.mockImplementation(async () => { vi.setSystemTime(new Date(T0.getTime() + 90_000)); return [row]; });
    const body = await (await call()).json();
    expect(body.results[0]).toMatchObject({ status: 'skipped', reason: 'time budget: next run' });
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
});

describe('x-intents publish route: no second identical price market', () => {
  it('marks an approved twin of a published price market failed and never creates it', async () => {
    reads_({ allowance: 100_000_000n, balanceOf: 100_000_000n });
    const twin = { ...row, id: '22222222-2222-3333-4444-555555555555', kind: 'price', symbol: 'BTC', threshold: 50_000,
      deadline: '2026-12-31', deadlineTime: '2026-12-31T00:00:00Z' };
    store.approvedIntentsToPublish.mockResolvedValue([twin]);
    store.livePriceIntents.mockResolvedValue([{ ...twin, id: 'published-1', status: 'published' }]);
    const body = await (await call()).json();
    expect(store.markIntentsFailedEach).toHaveBeenCalledWith(arcChain.id, [{ intentId: twin.id, error: expect.stringMatching(/duplicate: .*published intent published-1/) }]);
    expect(body.results).toEqual([{ status: 'duplicate', intentIds: [twin.id], reason: expect.stringMatching(/duplicate/) }]);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
    expect(publicClient.simulateContract).not.toHaveBeenCalled();
  });
});

describe('x-intents publish route: a duplicate step stops the whole ladder (audit 1.1)', () => {
  it('fails both steps of a two-step ladder whose first step is a duplicate, and creates nothing', async () => {
    reads_({ allowance: 100_000_000n, balanceOf: 100_000_000n });
    const step = (n: number, threshold: number) => ({ ...row, id: `3333333${n}-2222-3333-4444-555555555555`, kind: 'price', symbol: 'BTC', threshold,
      deadline: '2026-12-31', deadlineTime: '2026-12-31T00:00:00Z', ladderId: 'L', ladderStep: n });
    store.approvedIntentsToPublish.mockResolvedValue([step(1, 50_000), step(2, 55_000)]);
    store.livePriceIntents.mockResolvedValue([{ ...step(1, 50_000), id: 'published-1', status: 'published', ladderId: null, ladderStep: null }]);
    const body = await (await call()).json();
    // Both steps in one write.
    expect(store.markIntentsFailedEach).toHaveBeenCalledTimes(1);
    expect(store.markIntentsFailedEach.mock.calls[0][1]).toHaveLength(2);
    expect(store.markIntentsFailedEach.mock.calls[0][1][1]).toEqual({ intentId: step(2, 55_000).id, error: expect.stringMatching(/ladder not published: step 1 is a duplicate/) });
    expect(body.units).toBe(0);
    expect(walletClient.writeContract).not.toHaveBeenCalled();
    expect(publicClient.simulateContract).not.toHaveBeenCalled();
  });
});

describe('x-intents publish route: on-chain markets are reconciled before funding and readiness (pre-live audit 1.5)', () => {
  it('a market already on chain is settled with no balance, allowance or approve step, even with no USDC', async () => {
    reads_({ marketById: '0x' + '1'.repeat(40), balanceOf: () => { throw new Error('balance must not be read'); }, allowance: () => { throw new Error('allowance must not be read'); } });
    const body = await (await call()).json();
    // This stub row cannot be rebuilt into market terms, so the market found on chain cannot be verified against it
    // (independent audit, phase 8): it is failed for operator review, never recorded as published unverified. The
    // verified path is covered in x-intents-publish.test.ts.
    expect(body.results[0]).toMatchObject({ status: 'failed', intentIds: [row.id], error: expect.stringMatching(/operator review needed/) });
    expect(store.markIntentsPublished).not.toHaveBeenCalled();
    expect(walletClient.writeContract).not.toHaveBeenCalled();
    expect(publicClient.simulateContract).not.toHaveBeenCalled();
  });

  it('a new market with too little USDC is skipped and stays approved', async () => {
    reads_({ balanceOf: 0n, allowance: 0n });
    const body = await (await call()).json();
    expect(body.results[0]).toMatchObject({ status: 'skipped', intentIds: [row.id] });
    expect(walletClient.writeContract).not.toHaveBeenCalled();
    expect(store.markIntentsFailed).not.toHaveBeenCalled();
  });
});

describe('x-intents publish route: a ladder is published only when complete (pre-live audit 1.2)', () => {
  it('fails the approved steps of a ladder whose third step is no longer approved, in one write, and sends nothing', async () => {
    reads_({ allowance: 100_000_000n, balanceOf: 100_000_000n });
    const step = (n: number) => ({ ...row, id: `4444444${n}-2222-3333-4444-555555555555`, ladderId: 'L', ladderStep: n });
    store.approvedIntentsToPublish.mockResolvedValue([step(1), step(2)]);
    store.ladderMembers.mockResolvedValue(new Map([['L', [
      { id: step(1).id, ladderStep: 1, status: 'approved' }, { id: step(2).id, ladderStep: 2, status: 'approved' },
      { id: step(3).id, ladderStep: 3, status: 'failed' },
    ]]]));
    const body = await (await call()).json();
    expect(store.ladderMembers).toHaveBeenCalledWith(arcChain.id, ['L']);
    expect(store.markIntentsFailed).toHaveBeenCalledTimes(1);
    expect(store.markIntentsFailed).toHaveBeenCalledWith(arcChain.id, [step(1).id, step(2).id], expect.stringMatching(/ladder incomplete: step 3 is failed/));
    expect(body.results[0]).toMatchObject({ status: 'failed' });
    expect(walletClient.writeContract).not.toHaveBeenCalled();
  });
});
