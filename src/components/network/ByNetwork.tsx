import type { ReactNode } from 'react';
import { buildNetwork, networkSwitchOn } from '@/lib/network-selection';
import type { NetworkId } from '@/lib/networks';

/**
 * Words for each network, on pages that are made once for everybody. With two networks both are sent and globals.css shows the
 * one of <html data-network>, from the first picture on.
 */
export default function ByNetwork(words: Record<NetworkId, ReactNode>) {
  if (!networkSwitchOn()) return <>{words[buildNetwork()]}</>;
  return (
    <>
      <span data-only-network="testnet">{words.testnet}</span>
      <span data-only-network="mainnet">{words.mainnet}</span>
    </>
  );
}
