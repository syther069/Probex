import { describe, expect, it, vi } from 'vitest';
import { deferUntilUsed } from '@/lib/wallet-connect-deferred';

/** A stand-in for wagmi's WalletConnect connector: every method that needs the provider "loads" it. */
function fakeWalletConnect() {
  const loads = vi.fn();
  const create = (config: { storage?: { getItem: (key: string) => Promise<unknown> } | null }) => ({
    id: 'walletConnect',
    name: 'WalletConnect',
    type: 'walletConnect',
    config,
    async setup(this: { getProvider: () => Promise<unknown> }) { await this.getProvider(); },
    async getProvider() { loads(); return { provider: true }; },
    async isAuthorized(this: { getProvider: () => Promise<unknown> }) { await this.getProvider(); return true; },
    async connect(this: { getProvider: () => Promise<unknown> }) {
      await this.getProvider();
      return { accounts: ['0x1111111111111111111111111111111111111111'], chainId: 5042 };
    },
  });
  return { create, loads };
}

/** Builds the connector the way wagmi does: spread the result and call its methods on that object. */
function build(recent: string | null, failStorage = false) {
  const { create, loads } = fakeWalletConnect();
  const storage = {
    getItem: vi.fn(async (key: string) => {
      if (failStorage) throw new Error('blocked');
      return key === 'recentConnectorId' ? recent : null;
    }),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const connector = { ...(deferUntilUsed(create as any) as any)({ storage }), uid: 'u1' };
  return { connector, loads };
}

describe('deferUntilUsed (WalletConnect provider)', () => {
  it('does not load the provider at setup or on reconnect for a visitor who never used it', async () => {
    const { connector, loads } = build('injected');
    await connector.setup();
    expect(await connector.getProvider()).toBeUndefined();
    expect(await connector.isAuthorized()).toBe(false);
    expect(loads).not.toHaveBeenCalled();
  });

  it('loads the provider when the user picks WalletConnect, and keeps it after', async () => {
    const { connector, loads } = build(null);
    const result = await connector.connect({ chainId: 5042 });
    expect(result.chainId).toBe(5042);
    expect(loads).toHaveBeenCalled();
    expect(await connector.getProvider()).toEqual({ provider: true });
    expect(await connector.isAuthorized()).toBe(true);
  });

  it('restores a session at load when WalletConnect was the last wallet used', async () => {
    const { connector, loads } = build('walletConnect');
    await connector.setup();
    expect(loads).toHaveBeenCalledTimes(1);
    expect(await connector.isAuthorized()).toBe(true);
  });

  it('waits for an explicit connect when storage cannot be read', async () => {
    const { connector, loads } = build('walletConnect', true);
    await connector.setup();
    expect(await connector.getProvider()).toBeUndefined();
    expect(loads).not.toHaveBeenCalled();
  });

  it('keeps the connector id, name and type wagmi and the wallet modal read', () => {
    const { connector } = build(null);
    expect([connector.id, connector.name, connector.type]).toEqual(['walletConnect', 'WalletConnect', 'walletConnect']);
  });
});
