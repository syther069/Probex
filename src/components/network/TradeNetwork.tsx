'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { NetworkId } from '@/lib/networks';
import { tradeNetwork, walletNetwork, type TradeNetwork } from '@/lib/trade-network';
import { useNetwork } from './NetworkProvider';

const MarketNetworkContext = createContext<NetworkId | null>(null);

/**
 * Pins everything inside to the network the server rendered. A market page or list wraps itself in this, so its reads
 * and trades always use the chain its markets are on, even if the visitor's cookie changes in another tab.
 */
export function MarketNetwork({ id, children }: { id: NetworkId; children: ReactNode }) {
  return <MarketNetworkContext.Provider value={id}>{children}</MarketNetworkContext.Provider>;
}

/** The pinned network, or the one the visitor chose. */
export function useTradeNetwork(): TradeNetwork {
  const pinned = useContext(MarketNetworkContext);
  const { network } = useNetwork();
  return tradeNetwork(pinned ?? network);
}

/** The network the wallet, its balance and the account menu are for (see walletNetwork). */
export function useWalletNetwork(): TradeNetwork {
  return walletNetwork(useTradeNetwork());
}
