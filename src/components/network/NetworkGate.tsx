'use client';

import type { ReactNode } from 'react';
import { NETWORKS, type NetworkId } from '@/lib/networks';
import { isPrelaunchGatedPath } from '@/lib/network-selection';
import MainnetPrelaunch from './MainnetPrelaunch';
import { useNetwork } from './NetworkProvider';
import { useNetworkSwitch } from './NetworkSwitchHost';

/**
 * While mainnet is in prelaunch, gated app pages show the prelaunch panel on mainnet.
 * Before mount the network is not known yet, so both are rendered and the CSS in globals.css picks one from
 * `<html data-network>` (set before paint). After mount only the right one is rendered.
 */
export function NetworkGateView({ network, ready, pathname, children, onSwitch }: {
  network: NetworkId;
  ready: boolean;
  pathname: string;
  children: ReactNode;
  onSwitch?: (id: NetworkId) => void;
}) {
  if (NETWORKS.mainnet.status !== 'prelaunch' || !isPrelaunchGatedPath(pathname)) return <>{children}</>;
  if (ready) return network === 'mainnet' ? <MainnetPrelaunch onSwitch={onSwitch} /> : <>{children}</>;
  return (
    <>
      <div data-only-network="testnet">{children}</div>
      <div data-only-network="mainnet"><MainnetPrelaunch onSwitch={onSwitch} /></div>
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
    <NetworkGateView network={network} ready={ready} pathname={pathname} onSwitch={onSwitch ?? switchTo}>
      {children}
    </NetworkGateView>
  );
}
