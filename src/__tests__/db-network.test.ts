import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const neonMock = vi.hoisted(() => vi.fn((url: string) => ({ url })));
vi.mock('@neondatabase/serverless', () => ({ neon: neonMock }));

const TESTNET_URL = 'postgres://testnet.example/db';
const MAINNET_URL = 'postgres://mainnet.example/db';
const LIVE_URL = 'postgres://live.example/db';
const ACCOUNTS_URL = 'postgres://accounts.example/db';

async function freshDb() {
  vi.resetModules();
  return import('../lib/db');
}

beforeEach(() => {
  neonMock.mockClear();
  for (const name of ['DATABASE_URL', 'POSTGRES_URL', 'DATABASE_URL_TESTNET', 'DATABASE_URL_MAINNET', 'DATABASE_URL_ACCOUNTS']) {
    vi.stubEnv(name, '');
  }
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
});

afterEach(() => vi.unstubAllEnvs());

describe('getSql per network', () => {
  it('keeps today’s behaviour with no network', async () => {
    vi.stubEnv('DATABASE_URL', LIVE_URL);
    const { getSql } = await freshDb();
    expect(getSql()).toEqual({ url: LIVE_URL });
  });

  it('never uses DATABASE_URL for mainnet', async () => {
    vi.stubEnv('DATABASE_URL', LIVE_URL);
    const { getSql } = await freshDb();
    expect(() => getSql('mainnet')).toThrow('Database for mainnet is not configured');
    expect(neonMock).not.toHaveBeenCalled();
  });

  it('gives the two networks two distinct clients, one each', async () => {
    vi.stubEnv('DATABASE_URL_TESTNET', TESTNET_URL);
    vi.stubEnv('DATABASE_URL_MAINNET', MAINNET_URL);
    const { getSql } = await freshDb();
    const testnet = getSql('testnet');
    const mainnet = getSql('mainnet');
    expect(testnet).toEqual({ url: TESTNET_URL });
    expect(mainnet).toEqual({ url: MAINNET_URL });
    expect(getSql('testnet')).toBe(testnet);
    expect(getSql('mainnet')).toBe(mainnet);
    expect(neonMock).toHaveBeenCalledTimes(2);
  });

  it('lets testnet fall back to the live database while testnet is the build network (decision 7)', async () => {
    vi.stubEnv('DATABASE_URL', LIVE_URL);
    const { getSql } = await freshDb();
    expect(getSql('testnet')).toEqual({ url: LIVE_URL });
  });

  it('does not let testnet fall back to DATABASE_URL in a mainnet build', async () => {
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'mainnet');
    vi.stubEnv('DATABASE_URL', LIVE_URL);
    const { getSql } = await freshDb();
    expect(() => getSql('testnet')).toThrow('Database for testnet is not configured');
  });
});

describe('a mistyped database address', () => {
  it('is never repeated in the error: the driver quotes it, password included', async () => {
    const { neon } = await vi.importActual<typeof import('@neondatabase/serverless')>('@neondatabase/serverless');
    neonMock.mockImplementation(neon as never);
    const bad = 'postgres://user:hidden@bad host/db';
    expect(() => neon(bad)).toThrow('hidden'); // what the driver itself does
    for (const name of ['DATABASE_URL', 'DATABASE_URL_MAINNET', 'DATABASE_URL_ACCOUNTS']) vi.stubEnv(name, bad);
    const { getSql } = await freshDb();
    const { getAccountsSql } = await import('../lib/accounts-db');
    for (const open of [() => getSql(), () => getSql('testnet'), () => getSql('mainnet'), getAccountsSql]) {
      expect(open).toThrow(/^The (default|testnet|mainnet|accounts) database address is not valid$/);
    }
    neonMock.mockImplementation((url: string) => ({ url }));
  });
});

describe('getAccountsSql', () => {
  it('reads DATABASE_URL_ACCOUNTS only', async () => {
    vi.stubEnv('DATABASE_URL', LIVE_URL);
    vi.resetModules();
    const { getAccountsSql } = await import('../lib/accounts-db');
    expect(() => getAccountsSql()).toThrow('Accounts database is not configured');
    vi.stubEnv('DATABASE_URL_ACCOUNTS', ACCOUNTS_URL);
    expect(getAccountsSql()).toEqual({ url: ACCOUNTS_URL });
  });
});
