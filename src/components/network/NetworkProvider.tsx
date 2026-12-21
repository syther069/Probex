'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { getNetwork, type NetworkConfig, type NetworkId } from '@/lib/networks';
import { buildNetwork, defaultNetwork, networkCookie, networkSwitchOn, readNetworkCookie } from '@/lib/network-selection';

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

const initial = networkSwitchOn() ? defaultNetwork() : buildNetwork();
const NetworkContext = createContext<NetworkContextValue>({
  network: initial,
  config: getNetwork(initial),
  setNetwork: () => {},
  ready: false,
});

const CHANGE_EVENT = 'probex:network-change';
const subscribe = (notify: () => void) => {
  window.addEventListener(CHANGE_EVENT, notify);
  return () => window.removeEventListener(CHANGE_EVENT, notify);
};
const noSubscribe = () => () => {};

/**
 * The network the page shows (mainnet plan 5.2). Server render and hydration use the default so they match; after
 * that the cookie is read on every render (a `?network=` link sets it in the proxy, and navigation re-renders this
 * provider through usePathname). The init script has already set `<html data-network>` before paint.
 * With the network switch off it always gives the build network.
 */
export function NetworkProvider({ children }: { children: ReactNode }) {
  usePathname();
  const on = networkSwitchOn();
  const fallback = on ? defaultNetwork() : buildNetwork();
  const fromCookie = useSyncExternalStore(subscribe, () => readNetworkCookie(document.cookie), () => fallback);
  const network = on ? fromCookie : fallback;
  const ready = useSyncExternalStore(noSubscribe, () => true, () => false);

  // Keep <html data-network> (colours, gated content) in step with the cookie, which the proxy may also change.
  useEffect(() => {
    if (on && ready) document.documentElement.setAttribute('data-network', network);
  }, [on, network, ready]);

  const setNetwork = useCallback((id: NetworkId) => {
    if (!networkSwitchOn()) return;
    applyNetwork(id, document);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, []);

  const value = useMemo(() => ({ network, config: getNetwork(network), setNetwork, ready }), [network, setNetwork, ready]);
  return <NetworkContext.Provider value={value}>{children}</NetworkContext.Provider>;
}

export function useNetwork(): NetworkContextValue {
  return useContext(NetworkContext);
}
