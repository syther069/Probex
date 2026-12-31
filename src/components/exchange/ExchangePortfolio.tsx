'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { useAccount } from 'wagmi';
import { NotAllRead, NoTrades } from '@/app/portfolio/EmptyPortfolio';
import HistoryList from '@/app/portfolio/HistoryList';
import PositionsTable from '@/app/portfolio/PositionsTable';
import PageContainer from '@/components/layout/PageContainer';
import PageHeader from '@/components/layout/PageHeader';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import Button from '@/components/ui/Button';
import EmptyState from '@/components/ui/EmptyState';
import Segmented from '@/components/ui/Segmented';
import Skeleton from '@/components/ui/Skeleton';
import { StatCard } from '@/components/ui/StatCard';
import { formatUsdc, usdcUnit, wholeCents } from '@/components/ui/format';
import { Activity, Coins, Trend, Wallet } from '@/components/ui/icons';
import ConnectWalletButton from '@/components/wallet/ConnectWalletButton';
import { useRefreshUsdcBalance } from '@/hooks/useArcUsdcBalance';
import { useGlobalTime } from '@/hooks/useGlobalTime';
import { fetchPortfolio } from '@/lib/exchange/orders';
import { toHistory, toPosition } from '@/lib/exchange/portfolio';
import { friendlyError } from '@/lib/v2-trade-ui';
import MergePairs from './MergePairs';
import { useOrderActions } from './useOrderActions';
import YourOrders from './YourOrders';

type View = 'positions' | 'orders' | 'history';
const present = <T,>(v: T | null): v is T => v !== null;
/** The sum of the known amounts, or null when none is known. */
const total = (amounts: (string | null)[]): number | null => {
  const known = amounts.filter(present);
  return known.length ? Number(known.reduce((sum, raw) => sum + BigInt(raw), 0n)) / 1e6 : null;
};
/** Nothing is claimed on mainnet: winners are paid by themselves. */
const NO_CLAIM = { claimOf: () => null, onClaim: () => {}, busy: () => false, ready: false };

/** The Portfolio on mainnet: positions, waiting orders and history of the connected wallet, all from one answer of the exchange. */
export default function ExchangePortfolio() {
  const trade = useTradeNetwork();
  const { address } = useAccount();
  return (
    <PageContainer className="pt-8 pb-24 md:pb-16">
      <PageHeader
        title="Portfolio"
        sub={address ? <>Positions, orders and history of <span className="font-mono text-[14px] text-ink">{`${address.slice(0, 6)}…${address.slice(-4)}`}</span> on {trade.chain.name}.</> : `Your positions on ${trade.chain.name}.`}
        actions={address ? <Button variant="secondary" href="/markets">Browse markets</Button> : undefined}
      />
      {address ? <WalletOnExchange key={address} address={address} /> : (
        <EmptyState icon={<Wallet size={22} />} title="Connect your wallet to see your portfolio" body="Your positions, waiting orders and history appear here." action={<ConnectWalletButton />} />
      )}
    </PageContainer>
  );
}

function WalletOnExchange({ address }: { address: `0x${string}` }) {
  const trade = useTradeNetwork();
  const now = useGlobalTime();
  const client = useQueryClient();
  const refreshBalance = useRefreshUsdcBalance();
  const [view, setView] = useState<View>('positions');
  const [busy, setBusy] = useState<'held' | 'all' | null>(null);
  const { data, error, isPending, isFetching, refetch } = useQuery({ queryKey: ['exchange-portfolio', address], queryFn: () => fetchPortfolio(address), staleTime: 5_000, refetchInterval: 15_000, retry: 1 });
  const actions = useOrderActions(() => {
    void client.invalidateQueries({ queryKey: ['exchange-portfolio'] });
    void refreshBalance();
  });

  const test = trade.testnet || trade.local;
  const usdc = (n: number | null) => formatUsdc(n, { test });
  const positions = (data?.markets ?? []).map(toPosition).filter(present);
  const history = (data?.markets ?? []).map(toHistory).filter(present);
  const orders = data?.orders ?? [];
  const complete = data?.complete ?? false;
  const values = positions.flatMap((p) => [p.yes, p.no]).filter(present).map((side) => side.valueRaw);
  const value = values.length ? total(values) : complete ? 0 : null;
  const pnl = complete ? history.length ? total(history.map((entry) => entry.pnlRaw)) : 0 : null;
  const unpriced = positions.filter((p) => p.yesPriceMicro === null && p.stage !== 'resolved' && p.stage !== 'voided').length;
  // An empty list is a fact only when everything was read.
  const count = (n: number) => (complete || n > 0 ? ` ${n}` : '');
  const shown = view === 'positions' ? positions.length : view === 'orders' ? orders.length : history.length;
  const other = data?.otherMarkets.length ?? 0;

  const run = async (what: 'held' | 'all', act: () => Promise<string>) => {
    setBusy(what);
    try { toast.success(await act()); } catch (e) { toast.error(friendlyError(e)); } finally { setBusy(null); }
  };

  return (
    <section className="space-y-5" aria-label="Your positions, orders and history">
      {data && data.held > 0n && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-ink">
          <p className="max-w-reading">
            <strong className="font-medium">USDC refused a payment to this wallet.</strong> The exchange keeps {usdc(wholeCents(data.held))} for you. It can only go to this wallet, and anyone can ask to send it again. That costs a small network fee.
          </p>
          <Button size="sm" loading={busy === 'held'} disabled={busy !== null} onClick={() => void run('held', actions.sendHeld)}>Send it to my wallet</Button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard icon={<Trend size={18} />} label="Positions value" value={usdc(value)} hint="What your YES and NO shares are worth at the price between the two best waiting orders, or what they pay once the result is final." />
        <StatCard icon={<Wallet size={18} />} label="Cash" value={usdc(data ? wholeCents(data.usdc) : null)} hint="USDC in your wallet. Sales and wins are paid into it." />
        <StatCard
          icon={<Coins size={18} />} label="Profit and loss" tone={!pnl ? 'neutral' : pnl > 0 ? 'success' : 'danger'} value={pnl === null ? '—' : `${pnl > 0 ? '+' : ''}${usdc(pnl)}`}
          hint="Over every market you traded: what you got back and what you still hold, minus what you paid and the fees."
        />
        <StatCard icon={<Activity size={18} />} label="In waiting orders" value={usdc(data ? wholeCents(data.needed + 9_999n) : null)} hint="The most your waiting buys can take, with fees. It stays in your wallet until an order is matched." />
      </div>
      {complete && unpriced > 0 && (
        <p className="text-[13px] text-ink-3">{unpriced} market{unpriced === 1 ? ' has' : 's have'} no price now, because orders do not wait on both sides. {unpriced === 1 ? 'It is' : 'They are'} left out of the value and of the profit and loss.</p>
      )}
      {other > 0 && <p role="status" className="text-[13px] text-ink-3">{other} market{other === 1 ? '' : 's'} you traded in {other === 1 ? 'is' : 'are'} not on this site any more, so {other === 1 ? 'it is' : 'they are'} missing here. What you hold there stays yours on Arc.</p>}

      <Segmented
        label="Show" value={view} onChange={setView}
        items={[{ id: 'positions', label: `Positions${count(positions.length)}` }, { id: 'orders', label: `Orders${data ? ` ${orders.length}` : ''}` }, { id: 'history', label: `History${count(history.length)}` }]}
      />

      {data && !complete && other === 0 && positions.length + history.length > 0 && (
        <p role="status" className="rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-ink">What happened on Arc has not been read completely, so costs and profit are not known yet, and a market may be missing. The shares you see are right. It is tried again by itself.</p>
      )}
      {error && (
        <div role="alert" className="rounded-2xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-ink">
          {friendlyError(error)}{data ? ' The numbers here are from its last answer.' : ''}{' '}
          <button type="button" onClick={() => void refetch()} disabled={isFetching} className="font-medium underline underline-offset-2">Try again</button>
        </div>
      )}
      {isPending && !error && <div className="space-y-2" role="status" aria-label="Loading your positions"><Skeleton className="h-14" /><Skeleton className="h-14" /><Skeleton className="h-14" /></div>}

      {data && view === 'positions' && positions.length > 0 && <PositionsTable positions={positions} now={now} {...NO_CLAIM} />}
      {data && view === 'positions' && data.markets.map(({ market, yes, no }) => (
        <MergePairs key={market.id} marketId={market.id} status={market.status} yes={yes} no={no} unit={usdcUnit(test)} question={market.question} merge={actions.merge} />
      ))}
      {data && view === 'orders' && orders.length > 0 && (
        <YourOrders orders={orders} unit={usdcUnit(test)} actions={actions} most={orders.length} questionOf={(id) => data.markets.find((m) => m.market.id === id)?.market.question} />
      )}
      {data && view === 'history' && history.length > 0 && <HistoryList entries={history} explorer={trade.local ? null : trade.explorer} now={now} {...NO_CLAIM} />}
      {data && !error && shown === 0 && (view === 'orders'
        ? <EmptyState title="No waiting orders" body="An order that nobody takes at once waits here until it is matched, you cancel it, or trading ends." action={<Button variant="secondary" href="/markets">Browse markets</Button>} />
        : !complete
          ? <NotAllRead address={address} onRetry={() => void refetch()} busy={isFetching} />
          : history.length
            ? <EmptyState title="No open positions" body="The markets you finished are in your history, with their results." action={<Button variant="secondary" onClick={() => setView('history')}>Show history</Button>} />
            : <NoTrades address={address} network={trade.chain.name} usingAccount={false} hasHistory olderPools={0} />)}

      {/* Always here, also when nothing above could be read: it is the one way to stop every order without us. */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule pt-5">
        <p className="max-w-reading text-[13px] leading-relaxed text-ink-3">
          <strong className="font-medium text-ink-2">Stop every order you signed until now, in every market.</strong> It needs only your wallet and Arc, not our server. It costs a small network fee. What was matched before stays.
        </p>
        <Button size="sm" variant="secondary" loading={busy === 'all'} disabled={busy !== null} onClick={() => void run('all', actions.cancelAll)}>Cancel all on Arc</Button>
      </div>
    </section>
  );
}
