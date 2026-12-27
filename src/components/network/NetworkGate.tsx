'use client';

import type { ReactNode } from 'react';
import { NETWORKS, pagesOpen, type NetworkId, type NetworkStatus } from '@/lib/networks';
import { buildNetwork, isPrelaunchGatedPath, isTestnetOnlyPath, networkSwitchOn } from '@/lib/network-selection';
import MainnetPrelaunch from './MainnetPrelaunch';
import NotOnMainnetYet from './NotOnMainnetYet';
import { useNetwork } from './NetworkProvider';
import { useNetworkSwitch } from './NetworkSwitchHost';

/** What the pages go by: open for a local copy too. */
const pageStatus = (): NetworkStatus => (pagesOpen(NETWORKS.mainnet) ? 'live' : 'prelaunch');

/**
 * Keeps mainnet mode honest. In prelaunch, gated app pages show the prelaunch panel on mainnet. Once mainnet is live,
 * pages that still read only testnet show a "not on mainnet yet" panel instead of testnet data.
 * Before mount the network is not known yet, so both are rendered and the CSS in globals.css picks one from
 * `<html data-network>` (set before paint). After mount the page is hidden, not unmounted, on mainnet, and the panel is
 * left out on testnet. The page keeps the same wrapper in every state, so hydration never remounts it.
 */
export function NetworkGateView({ enabled, network, ready, pathname, children, onSwitch, status = pageStatus() }: {
  enabled: boolean;
  network: NetworkId;
  ready: boolean;
  pathname: string;
  children: ReactNode;
  onSwitch?: (id: NetworkId) => void;
  status?: NetworkStatus;
}) {
  const prelaunch = status === 'prelaunch';
  if (!enabled || !(prelaunch ? isPrelaunchGatedPath(pathname) : isTestnetOnlyPath(pathname))) return <>{children}</>;
  const hidePage = ready && network === 'mainnet';
  const showPanel = !ready || network === 'mainnet';
  return (
    <>
      <div data-only-network="testnet" hidden={hidePage}>{children}</div>
      {showPanel && (
        <div data-only-network="mainnet">
          {prelaunch ? <MainnetPrelaunch onSwitch={onSwitch} /> : <NotOnMainnetYet onSwitch={onSwitch} />}
        </div>
      )}
    </>
  );
}

/** A mainnet build has no other network to show: in prelaunch its gated pages are only the panel. */
export function mainnetBuildClosed(pathname: string, status: NetworkStatus = pageStatus()): boolean {
  return buildNetwork() === 'mainnet' && status === 'prelaunch' && isPrelaunchGatedPath(pathname);
}

export default function NetworkGate({ pathname, children, onSwitch }: {
  pathname: string;
  children: ReactNode;
  onSwitch?: (id: NetworkId) => void;
}) {
  const { network, ready } = useNetwork();
  const switchTo = useNetworkSwitch();
  if (mainnetBuildClosed(pathname)) return <MainnetPrelaunch />;
  return (
    <NetworkGateView enabled={networkSwitchOn()} network={network} ready={ready} pathname={pathname} onSwitch={onSwitch ?? switchTo}>
      {children}
    </NetworkGateView>
  );
}
