import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { sqlCalls, rpcChainId } = vi.hoisted(() => ({ sqlCalls: [] as string[], rpcChainId: { value: 5042002 as number | null } }));
vi.mock('@/lib/db', () => ({
  getSql: () => (strings: TemplateStringsArray) => { sqlCalls.push(strings.join('?')); return Promise.resolve([]); },
}));
// The route builds its own client; make its RPC answer as a different network than configured (mainnet).
vi.mock('viem', async (importOriginal) => {
  const actual = await importOriginal<typeof import('viem')>();
  return {
    ...actual,
    createPublicClient: () => ({
      getChainId: async () => { if (rpcChainId.value === null) throw new Error('rpc down'); return rpcChainId.value; },
      getBlockNumber: async () => 1n,
    }),
  };
});

beforeEach(() => {
  sqlCalls.length = 0;
  vi.stubEnv('CRON_SECRET', 'test-secret');
  vi.stubEnv('ENABLE_V1_MAINNET_INDEXING', 'true');
  vi.stubEnv('ARCSIGNAL_V1_MAINNET_DEPLOYMENT_BLOCK', '26619909');
});
afterEach(() => vi.unstubAllEnvs());

const call = async () => {
  const { POST } = await import('@/app/api/cron/index/route');
  return POST(new Request('http://localhost/api/cron/index?network=mainnet', { method: 'POST', headers: { authorization: 'Bearer test-secret' } }));
};

describe('V1 indexer refuses an RPC on a different chain (as index-v2 does)', () => {
  it('returns 503 and touches no database when the RPC is testnet but the app is configured for mainnet', async () => {
    rpcChainId.value = 5042002;
    const response = await call();
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ indexed: false, error: expect.stringContaining('refusing to index') });
    expect(sqlCalls).toHaveLength(0);
  });

  it('refuses when the RPC chain id cannot be read', async () => {
    rpcChainId.value = null;
    const response = await call();
    expect(response.status).toBe(503);
    expect(sqlCalls).toHaveLength(0);
  });
});
