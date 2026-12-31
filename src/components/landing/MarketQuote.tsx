'use client';

import type { ReactNode } from 'react';
import { useReadContract } from 'wagmi';
import { arcChain } from '@/lib/contracts';
import { PREDICTION_MARKET_AMM_V2_ABI } from '@/lib/contracts-v2';
import { v2PoolUnfunded, v2YesProbability } from '@/lib/market-insight';
import type { LandingMarket } from './marketSummary';

type Props = {
  market: LandingMarket;
  children: (yes: number | null, loading: boolean) => ReactNode;
};

// Share wagmi's query cache across the ticket, strip and chart. Indexed collateral
// is not the market price. Only AMM reserves can supply a spot quote.
function Reserves({ address, children }: Pick<Props, 'children'> & { address: `0x${string}` }) {
  const { data, isPending, isError } = useReadContract({
    address, abi: PREDICTION_MARKET_AMM_V2_ABI, functionName: 'reserves', chainId: arcChain.id,
    query: { staleTime: 20_000, refetchInterval: 30_000, retry: 1 },
  });
  const reserves = data as readonly [bigint, bigint] | undefined;
  const yes = reserves && !isError && !v2PoolUnfunded(reserves[0], reserves[1]) ? v2YesProbability(reserves[0], reserves[1]) : null;
  return <>{children(yes, isPending)}</>;
}

export function MarketQuote({ market, children }: Props) {
  return market.amm
    ? <Reserves address={market.amm}>{children}</Reserves>
    : <>{children(market.price, false)}</>;
}

export function cents(price: number | null) {
  if (price === null) return '—';
  const value = Math.round(price * 100);
  return (value === 0 ? '<1' : value === 100 ? '>99' : value) + '¢';
}
