'use client';

import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useWalletNetwork } from '@/components/network/TradeNetwork';
import { wholeCents } from '@/components/ui/format';
import { networkPath } from '@/lib/network-selection';
import type { NetworkId } from '@/lib/networks';

export type ArcWalletUsdcSnapshot = {
  nativeWei: string;
  erc20Raw: string;
  allowanceRaw: string;
  usdc: string;
  nativeUsdc: string;
};

/** The balance as the header writes it: cut to cents, never rounded up, as everywhere else. */
export const balanceText = (raw: bigint): string => wholeCents(raw).toFixed(2);

async function fetchArcWalletUsdc(address: string, network: NetworkId): Promise<ArcWalletUsdcSnapshot> {
  const response = await fetch(networkPath(`/api/wallet/balance?address=${encodeURIComponent(address)}`, network));
  const body = await response.json().catch(() => ({ error: 'USDC balance is temporarily unavailable' }));
  if (!response.ok) {
    throw new Error(typeof body.error === 'string' ? body.error : 'USDC balance is temporarily unavailable');
  }
  return body as ArcWalletUsdcSnapshot;
}

/** Reads every shown wallet balance again. Call it after a trade, claim or seed, so the header matches the chain. */
export function useRefreshUsdcBalance() {
  const client = useQueryClient();
  return useCallback(() => client.invalidateQueries({ queryKey: ['arc-usdc-balance'] }), [client]);
}

/** The wallet's USDC on the network it should be on (the market's own network inside a market page). */
export function useArcUsdcBalance(address?: string) {
  const { id: network } = useWalletNetwork();
  const query = useQuery({
    queryKey: ['arc-usdc-balance', network, address?.toLowerCase()],
    queryFn: () => fetchArcWalletUsdc(address!, network),
    enabled: !!address,
    staleTime: 10_000,
    retry: 1,
  });

  return {
    snapshot: query.data,
    nativeWei: query.data ? BigInt(query.data.nativeWei) : undefined,
    erc20Raw: query.data ? BigInt(query.data.erc20Raw) : undefined,
    allowanceRaw: query.data ? BigInt(query.data.allowanceRaw) : undefined,
    display: query.data ? balanceText(BigInt(query.data.erc20Raw)) : null,
    error: query.error instanceof Error ? query.error.message : null,
    isLoading: query.isLoading,
    refetch: query.refetch,
  };
}
