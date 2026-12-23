import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { getSigner, SignerRefused } from '../lib/signer';
import { NETWORKS } from '../lib/networks';

// Synthetic test keys, never real wallets.
const KEY_A = `0x${'11'.repeat(32)}` as const;
const KEY_B = `0x${'22'.repeat(32)}` as const;
const KEY_C = `0x${'33'.repeat(32)}` as const;

const testnetClient = { getChainId: async () => NETWORKS.testnet.chainId };
const mainnetClient = { getChainId: async () => NETWORKS.mainnet.chainId };

const KEY_NAMES = ['RESOLVER_PRIVATE_KEY', 'SETTLEMENT_PROPOSER_PRIVATE_KEY', 'ANCHOR_PRIVATE_KEY', 'PAUSE_GUARDIAN_PRIVATE_KEY', 'MARKET_CREATOR_PRIVATE_KEY'];

beforeEach(() => {
  for (const base of KEY_NAMES) {
    vi.stubEnv(base, '');
    vi.stubEnv(`${base}_TESTNET`, '');
    vi.stubEnv(`${base}_MAINNET`, '');
  }
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
});

afterEach(() => vi.unstubAllEnvs());

describe('getSigner', () => {
  it('returns the resolver account for testnet from the legacy name while testnet is the build network', async () => {
    vi.stubEnv('RESOLVER_PRIVATE_KEY', KEY_A);
    const account = await getSigner('testnet', 'resolver', testnetClient);
    expect(account.address).toBe(privateKeyToAccount(KEY_A).address);
  });

  it('uses the proposer key, else the resolver key, for proposals (as settle-v2 does today)', async () => {
    vi.stubEnv('RESOLVER_PRIVATE_KEY', KEY_A);
    expect((await getSigner('testnet', 'proposer', testnetClient)).address).toBe(privateKeyToAccount(KEY_A).address);
    vi.stubEnv('SETTLEMENT_PROPOSER_PRIVATE_KEY', KEY_B);
    expect((await getSigner('testnet', 'proposer', testnetClient)).address).toBe(privateKeyToAccount(KEY_B).address);
  });

  it('the pause guardian has its own key: no other key stands in for it', async () => {
    for (const base of KEY_NAMES.slice(0, 3)) vi.stubEnv(base, KEY_A);
    await expect(getSigner('testnet', 'guardian', testnetClient)).rejects.toThrow('PAUSE_GUARDIAN_PRIVATE_KEY');
    vi.stubEnv('PAUSE_GUARDIAN_PRIVATE_KEY', KEY_B);
    expect((await getSigner('testnet', 'guardian', testnetClient)).address).toBe(privateKeyToAccount(KEY_B).address);
  });

  it('mainnet market creation has its own key: no fallback, and never a key another role uses (M3)', async () => {
    vi.stubEnv('RESOLVER_PRIVATE_KEY_MAINNET', KEY_A);
    await expect(getSigner('mainnet', 'creator', mainnetClient)).rejects.toThrow('MARKET_CREATOR_PRIVATE_KEY_MAINNET');
    for (const base of KEY_NAMES.slice(0, 4)) {
      vi.stubEnv('RESOLVER_PRIVATE_KEY_MAINNET', '');
      vi.stubEnv(`${base}_MAINNET`, KEY_C);
      vi.stubEnv('MARKET_CREATOR_PRIVATE_KEY_MAINNET', KEY_C.toUpperCase().replace('0X', '0x'));
      await expect(getSigner('mainnet', 'creator', mainnetClient)).rejects.toThrow(/uses the same key as/);
      vi.stubEnv(`${base}_MAINNET`, '');
    }
    vi.stubEnv('MARKET_CREATOR_PRIVATE_KEY_MAINNET', KEY_B);
    expect((await getSigner('mainnet', 'creator', mainnetClient)).address).toBe(privateKeyToAccount(KEY_B).address);
  });

  it('refuses when the key is unset or malformed, without echoing it', async () => {
    await expect(getSigner('testnet', 'anchor', testnetClient)).rejects.toThrow(SignerRefused);
    vi.stubEnv('ANCHOR_PRIVATE_KEY', '0x1234');
    const error = await getSigner('testnet', 'anchor', testnetClient).catch((e: Error) => e);
    expect(error).toBeInstanceOf(SignerRefused);
    expect((error as Error).message).toContain('ANCHOR_PRIVATE_KEY');
    expect((error as Error).message).not.toContain('0x1234');
  });

  it('never reads the unsuffixed key for mainnet', async () => {
    vi.stubEnv('RESOLVER_PRIVATE_KEY', KEY_A);
    await expect(getSigner('mainnet', 'resolver', mainnetClient)).rejects.toThrow('RESOLVER_PRIVATE_KEY_MAINNET is not set');
  });

  it('refuses the same key on both networks', async () => {
    vi.stubEnv('RESOLVER_PRIVATE_KEY_TESTNET', KEY_A);
    vi.stubEnv('RESOLVER_PRIVATE_KEY_MAINNET', KEY_A.toUpperCase().replace('0X', '0x'));
    await expect(getSigner('mainnet', 'resolver', mainnetClient)).rejects.toThrow('same key on both networks');
    await expect(getSigner('testnet', 'resolver', testnetClient)).rejects.toThrow('same key on both networks');
    vi.stubEnv('RESOLVER_PRIVATE_KEY_MAINNET', KEY_C);
    expect((await getSigner('mainnet', 'resolver', mainnetClient)).address).toBe(privateKeyToAccount(KEY_C).address);
  });

  it('refuses when the RPC is on another chain', async () => {
    vi.stubEnv('RESOLVER_PRIVATE_KEY', KEY_A);
    await expect(getSigner('testnet', 'resolver', mainnetClient)).rejects.toThrow(
      `RPC chain ${NETWORKS.mainnet.chainId} is not testnet (${NETWORKS.testnet.chainId})`,
    );
  });

  it('refuses when the RPC chain id cannot be read', async () => {
    vi.stubEnv('RESOLVER_PRIVATE_KEY', KEY_A);
    const down = { getChainId: async () => { throw new Error('fetch failed'); } };
    await expect(getSigner('testnet', 'resolver', down)).rejects.toThrow('could not read the RPC chain id');
  });

  it('cronSigner turns a refusal into a 503 response and a success into the account', async () => {
    const { cronSigner } = await import('../lib/cron-auth');
    const refused = await cronSigner('testnet', 'anchor', testnetClient);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.response.status).toBe(503);
      expect(await refused.response.json()).toEqual({ error: 'ANCHOR_PRIVATE_KEY_TESTNET is not set' });
    }
    vi.stubEnv('ANCHOR_PRIVATE_KEY', KEY_B);
    const signed = await cronSigner('testnet', 'anchor', testnetClient);
    expect(signed.ok && signed.account.address).toBe(privateKeyToAccount(KEY_B).address);
  });

  it('refuses a compromised wallet', async () => {
    vi.resetModules();
    vi.doMock('../lib/status-labels', () => ({
      isCompromisedWallet: (address: string) => address === privateKeyToAccount(KEY_A).address,
    }));
    const { getSigner: freshGetSigner } = await import('../lib/signer');
    vi.stubEnv('RESOLVER_PRIVATE_KEY', KEY_A);
    await expect(freshGetSigner('testnet', 'resolver', testnetClient)).rejects.toThrow('compromised wallet');
    vi.doUnmock('../lib/status-labels');
  });
});
