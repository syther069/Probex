'use client';

import dynamic from 'next/dynamic';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import PageContainer from '@/components/layout/PageContainer';
import PageHeader from '@/components/layout/PageHeader';
import Button from '@/components/ui/Button';
import EmptyState from '@/components/ui/EmptyState';
import { Wallet } from '@/components/ui/icons';
import ConnectWalletButton from '@/components/wallet/ConnectWalletButton';
import { useOlderPools } from '@/hooks/useOlderPools';
import { useTradingAddress } from '@/hooks/usePortfolio';
import WalletPortfolio from './WalletPortfolio';

const OlderPoolMarkets = dynamic(() => import('./OlderPoolMarkets'), { ssr: false });

/** The portfolio of the page's network: positions, claims and history, and below them any stake from the first version. */
export default function PortfolioClient() {
  const trade = useTradeNetwork();
  const { address, usingAccount } = useTradingAddress();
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

/** The section for stakes from the first version is loaded only for a wallet that has any. */
function OlderPools({ address, usingAccount }: { address: string; usingAccount: boolean }) {
  const { data, refetch } = useOlderPools(address);
  return data?.length ? <OlderPoolMarkets positions={data} usingAccount={usingAccount} onClaimed={() => void refetch()} /> : null;
}
