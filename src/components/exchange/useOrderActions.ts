'use client';

import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { useWallet } from '@/hooks/useWallet';
import { cancelAllOnArc, cancelOnArc, cancelOrder, sendHeld, type Clients } from '@/lib/exchange/orders';
import type { ExchangeRules, OrderView } from '@/lib/exchange/types';
import { PlainError } from '@/lib/v2-trade-ui';

export type OrderActions = {
  /** Free, asked of our server. */
  cancel: (order: OrderView) => Promise<string>;
  /** These three are transactions of the wallet on Arc. */
  cancelOnArc: (order: OrderView) => Promise<string>;
  cancelAll: () => Promise<string>;
  sendHeld: () => Promise<string>;
};

/** What the connected wallet can do with its orders. Each gives back the sentence to show, or throws one. */
export function useOrderActions(rules: ExchangeRules | null, onDone: () => void): OrderActions {
  const { chain, local } = useTradeNetwork();
  const { address } = useAccount();
  const { data: walletClient } = useWalletClient();
  const { isWrongNetwork } = useWallet();
  const publicClient = usePublicClient({ chainId: chain.id });
  const run = async (act: (clients: Clients, rules: ExchangeRules) => Promise<string>): Promise<string> => {
    if (!address || !walletClient || !publicClient) throw new PlainError('Connect your wallet first.');
    if (!rules) throw new PlainError('The exchange does not answer right now. Try again in a moment.');
    if (isWrongNetwork) throw new PlainError(`Switch your wallet to ${chain.name} first.`);
    try {
      return await act({ chain, publicClient, walletClient, account: address }, rules);
    } finally { onDone(); }
  };
  return {
    cancel: (order) => run((c, r) => cancelOrder(c, { rules: r, hash: order.hash, local })),
    cancelOnArc: (order) => run((c, r) => cancelOnArc(c, { rules: r, order, local })),
    cancelAll: () => run((c, r) => cancelAllOnArc(c, { rules: r, local })),
    sendHeld: () => run((c, r) => sendHeld(c, { rules: r, local })),
  };
}
