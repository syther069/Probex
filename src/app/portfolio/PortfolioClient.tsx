'use client';

import dynamic from 'next/dynamic';
import { useAccount } from 'wagmi';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import PageContainer from '@/components/layout/PageContainer';
import PageHeader from '@/components/layout/PageHeader';
import Button from '@/components/ui/Button';
import EmptyState from '@/components/ui/EmptyState';
import { Wallet } from '@/components/ui/icons';
import ConnectWalletButton from '@/components/wallet/ConnectWalletButton';
import { useOlderPools } from '@/hooks/useOlderPools';
import { useOwnWallet, usePortfolio, useTradingAddress } from '@/hooks/usePortfolio';
import { shortAddress } from '@/lib/account/format';
import WalletPortfolio from './WalletPortfolio';

const OlderPoolMarkets = dynamic(() => import('./OlderPoolMarkets'), { ssr: false });

/** The portfolio of the page's network: positions, claims and history, and below them any stake from the first version. */
export default function PortfolioClient() {
  const trade = useTradeNetwork();
  const { address, usingAccount } = useTradingAddress();
  const own = useOwnWallet();
  const ownTraded = useHasTraded(own);
  return (
    <PageContainer className="pt-8 pb-24 md:pb-16">
      <PageHeader
        title="Portfolio"
        sub={address ? <>Positions and history of <span className="font-mono text-[14px] text-ink">{`${address.slice(0, 6)}…${address.slice(-4)}`}</span> on {trade.chain.name}.</> : `Your positions on ${trade.chain.name}.`}
        actions={address ? <Button variant="secondary" href="/markets">Browse markets</Button> : undefined}
      />
      {address ? (
        <div className="space-y-10">
          <WalletPortfolio key={address} brief={ownTraded === true} />
          {trade.version !== 'v3' && <OlderPools key={`pools-${address}`} address={address} usingAccount={usingAccount} />}
          {own && ownTraded && <OwnWallet key={`own-${own}`} address={own} />}
          {own && ownTraded === null && (
            <p role="status" className="text-[13px] text-ink-3">Your wallet {shortAddress(own)} could not be read completely, so trades you made with it directly may be missing here. It is tried again every minute.</p>
          )}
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

/** Whether an address ever traded here. Null when a read failed or was not complete, undefined while it is being read. */
function useHasTraded(address: string | undefined): boolean | null | undefined {
  const { version } = useTradeNetwork();
  const { data, isError } = usePortfolio(address, { refreshMs: 60_000 });
  const pools = useOlderPools(address, version !== 'v3').data;
  if (data?.positions.length || data?.history?.length || pools?.length) return true;
  if (isError || (data && data.enabled && (!data.complete || data.source === 'index'))) return null;
  return data ? false : undefined;
}

/** What the visitor's wallet bought by itself, before it had a Probex account. Only the wallet can sell or claim it. */
function OwnWallet({ address }: { address: string }) {
  const { version } = useTradeNetwork();
  const connected = useAccount().address !== undefined;
  return (
    <section aria-labelledby="own-wallet-title" className="space-y-5 border-t border-rule pt-8">
      <div>
        <h2 id="own-wallet-title" className="text-[20px] font-semibold tracking-[-0.02em] text-ink">In your wallet <span className="font-mono text-[17px]">{shortAddress(address)}</span></h2>
        <p className="mt-1 max-w-reading text-sm leading-relaxed text-ink-2">
          Shares you bought directly with this wallet, outside your Probex account. Sales and claims are paid into the wallet. To sell, open the market.
          {!connected && <strong className="font-medium text-warning"> Reconnect this wallet to claim or sell.</strong>}
        </p>
      </div>
      <WalletPortfolio wallet={address} />
      {version !== 'v3' && <OlderPools address={address} usingAccount={false} />}
    </section>
  );
}

/** The section for stakes from the first version is loaded only for a wallet that has any. */
function OlderPools({ address, usingAccount }: { address: string; usingAccount: boolean }) {
  const { data, refetch } = useOlderPools(address);
  return data?.length ? <OlderPoolMarkets positions={data} usingAccount={usingAccount} onClaimed={() => void refetch()} /> : null;
}
