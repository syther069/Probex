import type { CreateConnectorFn } from 'wagmi';

/* eslint-disable @typescript-eslint/no-explicit-any -- forwards wagmi's connector methods with their own `this` */

/**
 * Keeps a connector's provider from loading until it is used. Made for wagmi's WalletConnect connector, whose
 * provider (WalletConnect plus the Reown AppKit modal, about 300 KB gzip) the stock connector creates as soon as
 * wagmi calls `setup()` (when the config is created) and again on `getProvider()` / `isAuthorized()` (wagmi's
 * reconnect after hydration asks every connector). That downloaded it on every page for every visitor.
 *
 * With this wrapper the provider loads when the user picks the connector (`connect()`), or at load when it was the
 * last one used (wagmi's `recentConnectorId`), so an existing WalletConnect session still reconnects as before.
 * Until then the connector reports no provider and not authorized, which wagmi's reconnect skips.
 */
export function deferUntilUsed<C extends CreateConnectorFn<any, any, any>>(createConnector: C): C {
  const deferred = (config: Parameters<C>[0]) => {
    const connector = createConnector(config);
    let wanted = false;
    const isWanted = async (): Promise<boolean> => {
      if (wanted) return true;
      try {
        wanted = (await config.storage?.getItem('recentConnectorId')) === connector.id;
      } catch { /* storage unavailable: wait for an explicit connect */ }
      return wanted;
    };
    return {
      ...connector,
      async setup(this: any) {
        if (await isWanted()) await connector.setup?.call(this);
      },
      async connect(this: any, parameters?: any) {
        wanted = true;
        return connector.connect.call(this, parameters);
      },
      async getProvider(this: any, parameters?: any) {
        return (await isWanted()) ? connector.getProvider.call(this, parameters) : undefined;
      },
      async isAuthorized(this: any) {
        return (await isWanted()) ? connector.isAuthorized.call(this) : false;
      },
    };
  };
  return deferred as unknown as C;
}
