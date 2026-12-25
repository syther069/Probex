'use client';

import { useQuery } from '@tanstack/react-query';

/** One stake in a market of the first Probex version, as GET /api/portfolio returns it. */
export type PoolPosition = {
  marketId: string;
  /** 0 = follow, 1 = fade. */
  side: 0 | 1;
  stakeUsdc: number;
  claimed: boolean;
  isResolved: boolean;
  outcome: number;
  userWon: boolean | null;
  payout: number;
  /** Set on one of the two stakes when both sides were staked, so a refund counts once. */
  refundable?: boolean;
  market: { category: string; question: string; resolutionTime: number; followPool: string; fadePool: string; followToken?: 'YES' | 'NO'; aiPick?: 'YES' | 'NO' | null };
};

export const poolClaimable = (p: Pick<PoolPosition, 'isResolved' | 'userWon' | 'refundable' | 'claimed'>) =>
  p.isResolved && (p.userWon === true || p.refundable === true) && !p.claimed;

/**
 * A wallet's stakes from the first version, shared by the Portfolio and the menu badge. No new ones can be made and the
 * read is slow, so it is asked for once and kept for a while instead of every minute.
 */
export function useOlderPools(address: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['older-pools', address?.toLowerCase()],
    queryFn: async () => {
      const response = await fetch(`/api/portfolio?address=${address}`, { cache: 'no-store' });
      if (!response.ok) throw new Error('Older pool markets are unavailable');
      return ((await response.json()) as { positions?: PoolPosition[] }).positions ?? [];
    },
    enabled: !!address && enabled,
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
}
