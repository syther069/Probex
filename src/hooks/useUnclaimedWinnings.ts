'use client';

import { useEffect, useState } from 'react';
import { useAccount } from 'wagmi';
import { useWalletNetwork } from '@/components/network/TradeNetwork';
import { buildNetwork } from '@/lib/network-selection';

/**
 * Returns the count of resolved markets with an unclaimed payout or refund.
 * Uses lightweight indexed API query instead of expensive on-chain log scans.
 * Throttles polling and pauses when the tab is hidden. The API covers the build network only, so it is 0 on the other.
 */
export function useUnclaimedWinnings(): number {
  const { address } = useAccount();
  const covered = useWalletNetwork().id === buildNetwork();
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!address || !covered) {
      setCount(0);
      return;
    }

    let cancelled = false;

    const check = async () => {
      // Skip background polling if tab is not visible
      if (typeof document !== 'undefined' && document.hidden) return;

      try {
        const res = await fetch(`/api/portfolio?address=${encodeURIComponent(address)}`);
        if (!res.ok) return;

        const data = await res.json();
        if (cancelled || !data.positions) return;

        // The API exposes one refundable representative when both sides were staked.
        const unclaimed = data.positions.filter(
          (p: { isResolved: boolean; userWon: boolean; refundable?: boolean; claimed: boolean }) =>
            p.isResolved && (p.userWon || p.refundable) && !p.claimed
        ).length;

        setCount(unclaimed);
      } catch {
        // Silently fail to avoid UI disruption
      }
    };

    check();
    const interval = setInterval(check, 60_000);

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        check();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [address, covered]);

  return count;
}
