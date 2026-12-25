'use client';

import dynamic from 'next/dynamic';
import { useQuery } from '@tanstack/react-query';
import { useAccount } from 'wagmi';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import PageContainer from '@/components/layout/PageContainer';
import PageHeader from '@/components/layout/PageHeader';
import Button from '@/components/ui/Button';
import EmptyState from '@/components/ui/EmptyState';
import { Wallet } from '@/components/ui/icons';
import ConnectWalletButton from '@/components/wallet/ConnectWalletButton';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import type { PoolPosition } from './OlderPoolMarkets';
import WalletPortfolio from './WalletPortfolio';

const OlderPoolMarkets = dynamic(() => import('./OlderPoolMarkets'), { ssr: false });

/** The portfolio of the page's network: positions, claims and history, and below them any stake from the first version. */
export default function PortfolioClient() {
  const { address: walletAddress } = useAccount();
  const trade = useTradeNetwork();
  // With Probex accounts on, the portfolio is the signed-in account's.
  const account = useProbexAccount();
  const usingAccount = trade.accounts && account.address !== null;
  const address = usingAccount ? account.address ?? undefined : walletAddress;
  return (
    <PageContainer className="pt-8 pb-24 md:pb-16">
      <PageHeader
        title="Portfolio"
        sub={address ? <>Positions and history of <span className="font-mono text-[14px] text-ink">{`${address.slice(0, 6)}…${address.slice(-4)}`}</span> on {trade.chain.name}.</> : `Your positions on ${trade.chain.name}.`}
        actions={address ? <Button variant="secondary" href="/markets">Browse markets</Button> : undefined}
      />
      {address ? (
        <div className="space-y-10">
          <WalletPortfolio key={address} />
          {trade.version !== 'v3' && <OlderPools key={`pools-${address}`} address={address} usingAccount={usingAccount} />}
        </div>
      ) : (
        <EmptyState
          icon={<Wallet size={22} />}
          title="Sign in to see your portfolio"
          body="Your positions, what they are worth and anything ready to claim appear here."
          action={<ConnectWalletButton />}
        />
      )}
    </PageContainer>
  );
}

/** Asks once whether this wallet has stakes from the first version, and loads their section only when it does. */
function OlderPools({ address, usingAccount }: { address: string; usingAccount: boolean }) {
  const { data, refetch } = useQuery({
    queryKey: ['older-pools', address.toLowerCase()],
    queryFn: async () => {
      const response = await fetch(`/api/portfolio?address=${address}`, { cache: 'no-store' });
      if (!response.ok) throw new Error('Older pool markets are unavailable');
      return ((await response.json()) as { positions?: PoolPosition[] }).positions ?? [];
    },
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  return data?.length ? <OlderPoolMarkets positions={data} usingAccount={usingAccount} onClaimed={() => void refetch()} /> : null;
}
