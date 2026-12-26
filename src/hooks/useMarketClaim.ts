'use client';

import { useCallback } from 'react';
import type { Address, Hash } from 'viem';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import toast from 'react-hot-toast';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { formatUsd } from '@/components/ui/format';
import { showTxToast } from '@/components/ui/TxToast';
import { claimCalls } from '@/lib/account/calls';
import { describeSendResult } from '@/lib/account/quote';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import { isUserCancel } from '@/lib/user-cancel';
import { friendlyError } from '@/lib/v2-trade-ui';
import type { ClaimItem } from '@/lib/v2_1-claim';
import { useAfterTrade } from './usePortfolio';
import { useWallet } from './useWallet';

export const claimLabel = (claim: ClaimItem['claim']) => `${claim.kind === 'voided' ? 'Claim refund' : 'Claim'} ${formatUsd(Number(claim.payoutRaw) / 1e6)}`;

/**
 * One claim, the same on the Portfolio and on the market page: one click and one confirmation. A wallet's claim reads the
 * result and the tokens from Arc again and is simulated first (market-trade.ts), so a claim the contract would refuse never
 * reaches the wallet. On success the balance, the position and the history update, and the claim is saved.
 *
 * `wallet`: claim from the visitor's own wallet, also while a Probex account is signed in (see useOwnWallet).
 */
export function useMarketClaim({ wallet = false }: { wallet?: boolean } = {}) {
  const trade = useTradeNetwork();
  const { address: walletAddress } = useAccount();
  const publicClient = usePublicClient({ chainId: trade.chain.id });
  const { data: walletClient } = useWalletClient();
  const { isWrongNetwork, switchChain } = useWallet();
  // With Probex accounts on, positions and claims belong to the signed-in account.
  const account = useProbexAccount();
  const usingAccount = !wallet && trade.accounts && account.address !== null;
  const { confirmed } = useAfterTrade();

  /** Sends one claim. Throws when it failed; a dismissed prompt looks like a wallet rejection (isUserCancel). */
  const send = useCallback(async (item: ClaimItem): Promise<Hash | null> => {
    const market = item.marketAddress as Address;
    if (usingAccount) {
      if (account.status !== 'signed-in') throw new Error('Reconnect your wallet to claim.');
      const result = await account.send(claimCalls(market, item.claim, account.address!));
      if (result === 'cancelled') throw Object.assign(new Error('User rejected the request'), { name: 'UserRejectedRequestError' });
      const said = describeSendResult(result);
      if (said.kind === 'reverted') throw new Error(said.text);
      if (said.kind === 'pending') toast(said.text);
      void account.refreshBalance();
      void confirmed(result.txHash as Hash | null);
      return result.txHash as Hash | null;
    }
    if (!walletClient || !publicClient || !walletAddress) throw new Error('Connect your wallet to claim.');
    const { sendMarketClaim } = await import('@/lib/market-trade');
    const { hash } = await sendMarketClaim({ trade, market, publicClient, walletClient, account: walletAddress });
    void confirmed(hash);
    return hash;
  }, [usingAccount, account, walletClient, publicClient, walletAddress, trade, confirmed]);

  /** `send` with its messages. True when the claim is confirmed. */
  const claim = useCallback(async (item: ClaimItem): Promise<boolean> => {
    const id = toast.loading('Confirm the claim in your wallet…');
    try {
      const hash = await send(item);
      toast.dismiss(id);
      // A Probex account's claim that is still on its way: `send` said so.
      if (!hash) return false;
      const amount = formatUsd(Number(item.claim.payoutRaw) / 1e6);
      showTxToast({ title: item.claim.kind === 'voided' ? `Refund of ${amount} claimed` : `${amount} claimed`, detail: 'It is in your USDC balance.', hash, explorer: trade.explorer });
      return true;
    } catch (error) {
      if (isUserCancel(error)) toast.dismiss(id);
      else toast.error(friendlyError(error), { id });
      return false;
    }
  }, [send, trade.explorer]);

  const wrongNetwork = isWrongNetwork && !usingAccount;
  return {
    send, claim, usingAccount, address: usingAccount ? account.address ?? undefined : walletAddress,
    ready: (walletClient !== undefined || usingAccount) && !wrongNetwork,
    wrongNetwork, networkName: trade.chain.name, switchNetwork: () => switchChain({ chainId: trade.chain.id }),
  };
}
