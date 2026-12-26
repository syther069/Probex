'use client';

import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { poolClaimable, useOlderPools } from './useOlderPools';
import { useOwnWallet, usePortfolio, useTradingAddress } from './usePortfolio';

/**
 * How many markets the visitor can claim from right now, with the Probex account and with their own wallet together, for the number on the Portfolio menu item. It reads the same data
 * as the Portfolio page, so the two agree and a claim lowers the number at once. A result recorded while the site is open
 * shows within five minutes, or right away on the Portfolio.
 */
export function useUnclaimedWinnings(): number {
  const { address } = useTradingAddress();
  return useClaimsOf(address) + useClaimsOf(useOwnWallet());
}

function useClaimsOf(address: string | undefined): number {
  const { version } = useTradeNetwork();
  const portfolio = usePortfolio(address, { refreshMs: 5 * 60_000 });
  // V3 never had pool stakes.
  const pools = useOlderPools(address, version !== 'v3');
  if (!address) return 0;
  const older = version === 'v3' ? [] : pools.data ?? [];
  return (portfolio.data?.positions.filter((p) => p.claim !== null).length ?? 0) + older.filter(poolClaimable).length;
}
