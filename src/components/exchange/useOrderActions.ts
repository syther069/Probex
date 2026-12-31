'use client';

import type { Hex } from 'viem';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { useWallet } from '@/hooks/useWallet';
import { cancelAllOnArc, cancelOnArc, cancelOrder, mergePairs, sendHeld, type Clients } from '@/lib/exchange/orders';
import type { OrderView } from '@/lib/exchange/types';
import { PlainError } from '@/lib/v2-trade-ui';

export type OrderActions = {
  /** Free, asked of our server. */
  cancel: (order: OrderView) => Promise<string>;
  /** These are transactions of the wallet on Arc. */
  cancelOnArc: (order: OrderView) => Promise<string>;
  cancelAll: () => Promise<string>;
  sendHeld: () => Promise<string>;
  merge: (market: Hex, amount: bigint) => Promise<string>;
};

/** What the connected wallet can do with its orders. Each gives back the sentence to show, or throws one. Only `cancel` asks our server. */
export function useOrderActions(onDone: () => void): OrderActions {
  const { chain, exchange, usdc } = useTradeNetwork();
  const { address } = useAccount();
  const { data: walletClient } = useWalletClient();
  const { isWrongNetwork } = useWallet();
  const publicClient = usePublicClient({ chainId: chain.id });
  const run = async (act: (clients: Clients) => Promise<string>): Promise<string> => {
    if (!address || !walletClient || !publicClient) throw new PlainError('Connect your wallet first.');
    if (isWrongNetwork) throw new PlainError(`Switch your wallet to ${chain.name} first.`);
    try {
      return await act({ chain, exchange, usdc, publicClient, walletClient, account: address });
    } finally { onDone(); }
  };
  return {
    cancel: (order) => run((c) => cancelOrder(c, order.hash)),
    cancelOnArc: (order) => run((c) => cancelOnArc(c, order)),
    cancelAll: () => run(cancelAllOnArc),
    sendHeld: () => run(sendHeld),
    merge: (market, amount) => run((c) => mergePairs(c, market, amount)),
  };
}
