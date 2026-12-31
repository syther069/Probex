import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isV1WriteAllowed, V1_WRITES_DISABLED_REASON } from '@/lib/automation-policy';
import { MAINNET_CONSOLE_ONLY } from '@/lib/mainnet-launch';
import { closed } from './fixtures/closed';

// Spies prove the generate job stops before any chain read or wallet client.
const readContract = vi.fn();
const createWalletClient = vi.fn();

vi.mock('viem', async (importOriginal) => ({
  ...(await importOriginal<typeof import('viem')>()),
  createWalletClient: (...args: unknown[]) => createWalletClient(...args),
}));
vi.mock('@/lib/contracts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contracts')>()),
  publicClient: { readContract: (...args: unknown[]) => readContract(...args) },
}));
// V2 is configured but not ready (for example, the operator is unfunded), which used to trigger the V1 fallback.
vi.mock('@/lib/contracts-v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contracts-v2')>()),
  ARCSIGNAL_V2_ENABLED: true,
  ARCSIGNAL_V2_FACTORY_ADDRESS: '0x46f34037823fF79a7dcA49E0C219eb95a4d9A6B2',
}));
vi.mock('@/lib/v2-settlement-readiness', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/v2-settlement-readiness')>()),
  checkV2SettlementReady: async () => ({ ready: false, reason: 'operator has no gas' }),
}));

// Test-only private key (not a real wallet); the guard must stop before it is ever used.
const TEST_KEY = `0x${'11'.repeat(32)}`;

beforeEach(() => {
  readContract.mockReset();
  createWalletClient.mockReset();
  // generate and resolve can sign, so they take the signing secret.
  vi.stubEnv('CRON_SIGNING_SECRET', 'test-secret'); vi.stubEnv('CRON_SECRET', 'read-only-secret');
  vi.stubEnv('ENABLE_MARKET_AUTOMATION', 'true');
  vi.stubEnv('RESOLVER_PRIVATE_KEY', TEST_KEY);
});
afterEach(() => vi.unstubAllEnvs());

const authorized = () => new Request('http://localhost/api/cron/generate?network=mainnet', {
  method: 'POST',
  headers: { authorization: 'Bearer test-secret' },
});

describe('isV1WriteAllowed', () => {
  it('never allows V1 writes on mainnet, whatever the flag says', () => {
    for (const flag of [undefined, '', 'false', 'true', ' TRUE ']) expect(isV1WriteAllowed(flag, false)).toBe(false);
  });

  it('allows V1 writes on testnet only when the flag is exactly true', () => {
    expect(isV1WriteAllowed(undefined, true)).toBe(false);
    expect(isV1WriteAllowed('false', true)).toBe(false);
    expect(isV1WriteAllowed('yes', true)).toBe(false);
    expect(isV1WriteAllowed(' true ', true)).toBe(true);
  });
});

describe('generate job on mainnet when V2 is not ready', () => {
  // Mainnet plan PR 6: while mainnet is in prelaunch every signing job refuses first, so V1 can never be written.
  it.each([[undefined], ['true']])('refuses before any V1 fallback while mainnet is closed (ENABLE_V1_WRITES=%s)', async (flag) => {
    if (flag !== undefined) vi.stubEnv('ENABLE_V1_WRITES', flag);
    vi.resetModules(); vi.doMock('@/lib/networks', closed);
    const { POST } = await import('@/app/api/cron/generate/route');
    const response = await POST(authorized());
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: 'Arc is in prelaunch; signing jobs are off' });
    expect(readContract).not.toHaveBeenCalled();
    expect(createWalletClient).not.toHaveBeenCalled();
  });
});

describe('generate job now that mainnet is open', () => {
  it.each([[undefined], ['true']])('creates nothing on mainnet, with V1 or anything else (ENABLE_V1_WRITES=%s)', async (flag) => {
    if (flag !== undefined) vi.stubEnv('ENABLE_V1_WRITES', flag);
    vi.doUnmock('@/lib/networks'); vi.resetModules();
    const { POST } = await import('@/app/api/cron/generate/route');
    const response = await POST(authorized());
    await expect(response.json()).resolves.toEqual({ skipped: true, reason: MAINNET_CONSOLE_ONLY });
    expect(readContract).not.toHaveBeenCalled();
    expect(createWalletClient).not.toHaveBeenCalled();
  });
  it('and never runs for mainnet on our site, which is a testnet build', async () => {
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet'); vi.stubEnv('ENABLE_V1_WRITES', 'true');
    vi.resetModules();
    const { POST } = await import('@/app/api/cron/generate/route');
    expect((await POST(authorized())).status).toBe(409);
    expect(readContract).not.toHaveBeenCalled();
    expect(createWalletClient).not.toHaveBeenCalled();
  });
});

describe('V1 resolve job on testnet', () => {
  it('needs ENABLE_V1_WRITES=true before doing anything', async () => {
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
    vi.resetModules();
    const { POST } = await import('@/app/api/cron/resolve/route');
    const response = await POST(new Request('http://localhost/api/cron/resolve?network=testnet', {
      method: 'POST',
      headers: { authorization: 'Bearer test-secret' },
    }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ message: V1_WRITES_DISABLED_REASON });
    expect(createWalletClient).not.toHaveBeenCalled();
  });
});
