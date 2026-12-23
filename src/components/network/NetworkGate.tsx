'use client';

import type { ReactNode } from 'react';
import { NETWORKS, type NetworkId } from '@/lib/networks';
import { isPrelaunchGatedPath, networkSwitchOn } from '@/lib/network-selection';
import MainnetPrelaunch from './MainnetPrelaunch';
import { useNetwork } from './NetworkProvider';
import { useNetworkSwitch } from './NetworkSwitchHost';

/**
 * While mainnet is in prelaunch, gated app pages show the prelaunch panel on mainnet.
 * Before mount the network is not known yet, so both are rendered and the CSS in globals.css picks one from
 * `<html data-network>` (set before paint). After mount the page is hidden, not unmounted, on mainnet, and the panel is
 * left out on testnet. The page keeps the same wrapper in every state, so hydration never remounts it.
 */
export function NetworkGateView({ enabled, network, ready, pathname, children, onSwitch }: {
  enabled: boolean;
  network: NetworkId;
  ready: boolean;
  pathname: string;
  children: ReactNode;
  onSwitch?: (id: NetworkId) => void;
}) {
  if (!enabled || NETWORKS.mainnet.status !== 'prelaunch' || !isPrelaunchGatedPath(pathname)) return <>{children}</>;
  const hidePage = ready && network === 'mainnet';
  const showPanel = !ready || network === 'mainnet';
  return (
    <>
      <div data-only-network="testnet" hidden={hidePage}>{children}</div>
      {showPanel && <div data-only-network="mainnet"><MainnetPrelaunch onSwitch={onSwitch} /></div>}
    </>
  );
}

export default function NetworkGate({ pathname, children, onSwitch }: {
  pathname: string;
  children: ReactNode;
  onSwitch?: (id: NetworkId) => void;
}) {
  const { network, ready } = useNetwork();
  const switchTo = useNetworkSwitch();
  return (
    <NetworkGateView enabled={networkSwitchOn()} network={network} ready={ready} pathname={pathname} onSwitch={onSwitch ?? switchTo}>
      {children}
    </NetworkGateView>
  );
}
