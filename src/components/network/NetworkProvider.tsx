'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { getNetwork, type NetworkConfig, type NetworkId } from '@/lib/networks';
import { defaultNetwork, networkCookie, readNetworkCookie } from '@/lib/network-selection';

type DocumentLike = { cookie: string; documentElement: { setAttribute(name: string, value: string): void } };

/** Remember the network and mark `<html data-network>` (mainnet colours, gated content). */
export function applyNetwork(id: NetworkId, doc: DocumentLike): void {
  doc.cookie = networkCookie(id);
  doc.documentElement.setAttribute('data-network', id);
}

export type NetworkContextValue = {
  network: NetworkId;
  config: NetworkConfig;
  setNetwork: (id: NetworkId) => void;
  /** False on the server and before the first effect: `network` is then the default, not the cookie. */
  ready: boolean;
};

const initial = defaultNetwork();
const NetworkContext = createContext<NetworkContextValue>({
  network: initial,
  config: getNetwork(initial),
  setNetwork: () => {},
  ready: false,
});

/**
 * The network the page shows (mainnet plan 5.2). Server render and first client render use the default so hydration
 * matches; the cookie is read after mount, and again on every navigation (a `?network=` link sets it in the proxy).
 * The init script has already set `<html data-network>` before paint, so nothing flashes.
 */
export function NetworkProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [network, setState] = useState<NetworkId>(initial);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setState(readNetworkCookie(document.cookie));
    setReady(true);
  }, [pathname]);

  const setNetwork = useCallback((id: NetworkId) => {
    applyNetwork(id, document);
    setState(id);
  }, []);

  const value = useMemo(() => ({ network, config: getNetwork(network), setNetwork, ready }), [network, setNetwork, ready]);
  return <NetworkContext.Provider value={value}>{children}</NetworkContext.Provider>;
}

export function useNetwork(): NetworkContextValue {
  return useContext(NetworkContext);
}
