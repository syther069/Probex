import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, keccak256, toBytes, type Hex } from 'viem';

// Captured SQL from both tagged-template calls and sql.transaction((tx) => [...]).
const calls: { text: string; values: unknown[] }[] = [];
vi.mock('@/lib/db', () => ({
  getSql: () => {
    const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ text: strings.join('?'), values });
      return Promise.resolve([]);
    };
    (tag as unknown as { transaction: unknown }).transaction = async (fn: (tx: typeof tag) => unknown[]) => fn(tag);
    return tag;
  },
}));

const receipt = vi.fn();
const readContract = vi.fn();
vi.mock('@/lib/contracts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contracts')>()),
  publicClient: {
    getTransactionReceipt: (...a: unknown[]) => receipt(...a),
    readContract: (...a: unknown[]) => readContract(...a),
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));

import { ARCSIGNAL_ADDRESS, arcChain } from '@/lib/contracts';
import { isV1IndexingAllowed, upsertGeneratedMarketIndex, v1SyncId, getMarketIndexHealth } from '@/lib/indexed-markets';

beforeEach(() => { calls.length = 0; receipt.mockReset(); readContract.mockReset(); });
afterEach(() => vi.unstubAllEnvs());

const insertInto = (table: string) => calls.find((c) => new RegExp(`insert into ${table}\\b`, 'i').test(c.text));

describe('v1SyncId and isV1IndexingAllowed', () => {
  it('keeps the testnet history row and gives mainnet its own cursor (same convention as index-v2)', () => {
    expect(v1SyncId(5042002)).toBe('arc-main');
    expect(v1SyncId(5042)).toBe('arc-main:5042');
  });

  it('indexes V1 on mainnet only with ENABLE_V1_MAINNET_INDEXING=true; always on testnet', () => {
    expect(isV1IndexingAllowed(undefined, true)).toBe(true);
    expect(isV1IndexingAllowed(undefined, false)).toBe(false);
    expect(isV1IndexingAllowed('false', false)).toBe(false);
    expect(isV1IndexingAllowed('true', false)).toBe(true);
  });

  it('reads index health from the active chain cursor', async () => {
    await getMarketIndexHealth().catch(() => null);
    const health = calls.find((c) => /from sync_state/i.test(c.text));
    expect(health?.values).toContain(v1SyncId(arcChain.id));
  });
});

describe('writers stamp chain_id and contract_address', () => {
  it('upsertGeneratedMarketIndex writes the active chain and, for V1, the V1 contract address', async () => {
    await upsertGeneratedMarketIndex({
      marketId: 'BTC-PRICE-24h-1', category: 'CRYPTO', question: 'Q', analysisJson: '{}', resolutionTime: 1n, createdBlock: 1n,
    } as never);
    const insert = insertInto('markets_index');
    expect(insert?.text).toMatch(/chain_id/);
    expect(insert?.values).toContain(arcChain.id);
    expect(insert?.values.map(String).map((v) => v.toLowerCase())).toContain(ARCSIGNAL_ADDRESS.toLowerCase());
  });

  it('the verified-stake (vote) route writes the active chain and the V1 contract address', async () => {
    const wallet = '0x1111111111111111111111111111111111111111';
    const topic0 = keccak256(toBytes('Staked(string,address,uint8,uint256)'));
    const data = encodeAbiParameters(
      [{ type: 'string' }, { type: 'address' }, { type: 'uint8' }, { type: 'uint256' }],
      ['BTC-PRICE-24h-1', wallet, 0, 5_000_000n],
    );
    receipt.mockResolvedValue({
      status: 'success', to: ARCSIGNAL_ADDRESS, blockNumber: 10n, transactionHash: `0x${'b'.repeat(64)}`,
      logs: [{ address: ARCSIGNAL_ADDRESS, data, topics: [topic0] as Hex[], logIndex: 0 }],
    });
    readContract.mockResolvedValue({
      marketId: 'BTC-PRICE-24h-1', category: 'CRYPTO', question: 'Q', analysisJson: '', resolutionTime: 1n,
      followPool: 5_000_000n, fadePool: 0n, resolved: false, outcome: 0,
    });
    const { POST } = await import('@/app/api/markets/[id]/vote/route');
    await POST(new Request('http://localhost/api/markets/x/vote', {
      method: 'POST',
      body: JSON.stringify({ txHash: `0x${'b'.repeat(64)}`, walletAddress: wallet, marketId: 'BTC-PRICE-24h-1', direction: 'follow', amount: '5' }),
    }), { params: Promise.resolve({ id: 'BTC-PRICE-24h-1' }) });
    const insert = insertInto('markets_index');
    expect(insert, 'vote route did not reach the markets_index upsert').toBeDefined();
    expect(insert?.text).toMatch(/chain_id/);
    expect(insert?.values).toContain(arcChain.id);
    expect(insert?.values.map(String).map((v) => v.toLowerCase())).toContain(ARCSIGNAL_ADDRESS.toLowerCase());
  });
});

describe('V1 indexer route on mainnet', () => {
  it('skips without touching the database unless ENABLE_V1_MAINNET_INDEXING=true', async () => {
    vi.stubEnv('CRON_SECRET', 'test-secret');
    const { POST } = await import('@/app/api/cron/index/route');
    const response = await POST(new Request('http://localhost/api/cron/index?network=mainnet', { method: 'POST', headers: { authorization: 'Bearer test-secret' } }));
    await expect(response.json()).resolves.toMatchObject({ skipped: true });
    expect(calls).toHaveLength(0);
  });
});
