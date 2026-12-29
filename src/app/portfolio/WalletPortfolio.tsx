'use client';

import { useCallback, useState } from 'react';
import toast from 'react-hot-toast';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import Button from '@/components/ui/Button';
import EmptyState from '@/components/ui/EmptyState';
import Segmented from '@/components/ui/Segmented';
import Skeleton from '@/components/ui/Skeleton';
import { StatCard } from '@/components/ui/StatCard';
import { formatUsd, formatUsdc, wholeCents } from '@/components/ui/format';
import { Coins, Trend, Trophy, Wallet } from '@/components/ui/icons';
import { useArcUsdcBalance } from '@/hooks/useArcUsdcBalance';
import { useGlobalTime } from '@/hooks/useGlobalTime';
import { useMarketClaim } from '@/hooks/useMarketClaim';
import { poolClaimable, useOlderPools } from '@/hooks/useOlderPools';
import { usePortfolio } from '@/hooks/usePortfolio';
import { shortAddress } from '@/lib/account/format';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import { runClaimAll, type ClaimItem } from '@/lib/v2_1-claim';
import type { PortfolioPosition } from '@/lib/v2_1-portfolio';
import { NotAllRead, NoTrades } from './EmptyPortfolio';
import HistoryList from './HistoryList';
import PositionsTable from './PositionsTable';

type View = 'positions' | 'history';

/** The sum of the known amounts, or null when none is known. */
function total(amounts: (string | null | undefined)[]): number | null {
  const known = amounts.filter((raw): raw is string => typeof raw === 'string');
  return known.length ? Number(known.reduce((sum, raw) => sum + BigInt(raw), 0n)) / 1e6 : null;
}
const sidesOf = (p: PortfolioPosition) => [p.yes, p.no].filter((side) => side !== null);
/** Lost shares stay in the wallet for ever and pay nothing: the History says so, the open positions leave them out. */
const isLost = (p: PortfolioPosition) => p.stage === 'resolved' && p.claim === null;

/**
 * Positions, claims and history of one address on the page's network: the one the visitor trades from, or their own `wallet`
 * next to a Probex account. `brief`: when there is nothing at all, one line says so, because the wallet's trades follow.
 */
export default function WalletPortfolio({ wallet, brief = false }: { wallet?: string; brief?: boolean }) {
  const trade = useTradeNetwork();
  const now = useGlobalTime();
  const claims = useMarketClaim({ wallet: wallet !== undefined });
  const { usingAccount } = claims;
  const address = wallet ?? claims.address;
  const { balance } = useProbexAccount();
  const walletUsdc = useArcUsdcBalance(address).erc20Raw;
  const { data, error, isPending, refetch, isFetching } = usePortfolio(address, { refreshMs: 60_000 });
  const pools = useOlderPools(address, trade.version !== 'v3').data;
  const [view, setView] = useState<View>('positions');
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  // Claimed a moment ago. The button goes at once; the row follows when the new data is here.
  const [claimedIds, setClaimedIds] = useState<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = useState<{ index: number; total: number } | null>(null);

  const { claim, send } = claims;
  const claimOne = useCallback(async (item: ClaimItem) => {
    setBusyIds((ids) => new Set(ids).add(item.marketId));
    if (await claim(item)) setClaimedIds((ids) => new Set(ids).add(item.marketId));
    setBusyIds((ids) => { const next = new Set(ids); next.delete(item.marketId); return next; });
  }, [claim]);

  const items = new Map((data?.positions ?? []).flatMap((p): [string, ClaimItem][] => (p.claim && !claimedIds.has(p.marketId)
    ? [[p.marketId, { marketId: p.marketId, marketAddress: p.marketAddress, claim: p.claim }]] : [])));
  const claimable = [...items.values()];
  const claimableTotal = total(claimable.map((item) => item.claim.payoutRaw)) ?? 0;

  // The menu badge counts older pool markets too, so this number has to include them.
  const poolPayout = (pools ?? []).filter(poolClaimable).reduce((sum, p) => sum + p.payout, 0);

  const claimAll = async () => {
    const id = toast.loading(`Claiming 1 of ${claimable.length}. Confirm in your wallet.`);
    const result = await runClaimAll(claimable, async (item) => {
      if (await send(item)) setClaimedIds((ids) => new Set(ids).add(item.marketId));
    }, (p) => {
      setProgress(p);
      toast.loading(`Claiming ${p.index} of ${p.total}. Confirm in your wallet.`, { id });
    });
    setProgress(null);
    const left = result.skipped.length + (result.stoppedByUser ? 1 : 0);
    const said = [`${result.claimed.length} claimed`, result.failed.length ? `${result.failed.length} failed` : '', left ? `${left} not claimed` : ''].filter(Boolean).join(', ');
    if (result.failed.length) toast.error(said, { id });
    else if (result.stoppedByUser) toast(said, { id });
    else toast.success(said, { id });
  };

  if (!address || (data && !data.enabled)) return null;

  const usdc = (n: number | null) => formatUsdc(n, { test: trade.testnet });
  const history = data?.history ?? null;
  const positions = (data?.positions ?? []).filter((p) => (history === null || !isLost(p)) && !(p.claim && claimedIds.has(p.marketId)));
  const pnl = history ? total(history.map((entry) => entry.pnlRaw)) : total(positions.flatMap(sidesOf).map((side) => side.pnlRaw));
  const unknown = history?.some((entry) => entry.pnlRaw === null) ?? false;
  const cash = usingAccount ? balance : walletUsdc;
  const showHistory = view === 'history' && history !== null;
  // "Nothing" is only a fact when every market was read. Until then an empty list is unknown: no zero, and no "no trades".
  const allRead = data !== undefined && data.complete && data.source !== 'index';
  const nothing = data !== undefined && (showHistory ? history : positions).length === 0;
  if (brief && nothing && allRead && !error && !history?.length && pools?.length === 0) {
    return <p className="rounded-2xl border border-rule/80 bg-panel px-5 py-4 text-sm text-ink-2">Your Probex account <span className="font-mono text-ink">{shortAddress(address)}</span> has not traded yet. New trades will show here.</p>;
  }
  const count = (n: number) => (allRead || n > 0 ? ` ${n}` : '');
  const shared = {
    now, onClaim: (item: ClaimItem) => void claimOne(item), claimOf: (id: string) => items.get(id) ?? null,
    busy: (id: string) => busyIds.has(id), ready: claims.ready && progress === null,
  };

  return (
    <section className="space-y-5" aria-label={wallet ? 'Positions and history of your wallet' : 'Your positions and history'}>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard icon={<Trend size={18} />} label="Positions value" value={allRead || positions.length ? usdc(total(positions.flatMap(sidesOf).map((side) => side.valueRaw)) ?? 0) : '—'} hint="What your YES and NO shares are worth at the market price now, or what they pay once the result is in." />
        <StatCard icon={<Wallet size={18} />} label="Cash" value={usdc(cash === null || cash === undefined ? null : wholeCents(cash))} hint={`USDC in your ${usingAccount ? 'Probex account' : 'wallet'}. Claims are paid into it.`} />
        <StatCard
          icon={<Coins size={18} />} label="Profit and loss" tone={!pnl ? 'neutral' : pnl > 0 ? 'success' : 'danger'}
          value={pnl === null ? '—' : `${pnl > 0 ? '+' : ''}${usdc(pnl)}`}
          hint={`${history ? 'Over every market you traded' : 'Over your positions'}: what you got back and what you still hold, minus what you paid.${unknown ? ' Markets with unknown amounts are left out.' : ''}`}
        />
        <StatCard icon={<Trophy size={18} />} label="Ready to claim" value={allRead || claimableTotal + poolPayout > 0 ? usdc(claimableTotal + poolPayout) : '—'} tone={claimable.length || poolPayout > 0 ? 'success' : 'neutral'} hint={`Wins and refunds you have not claimed yet.${poolPayout > 0 ? ` ${formatUsd(poolPayout)} of it is in older pool markets, at the bottom of this page.` : ''}`} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        {history ? (
          <Segmented
            label="Show" value={view} onChange={setView}
            items={[{ id: 'positions', label: `Positions${count(positions.length)}` }, { id: 'history', label: `History${count(history.length)}` }]}
          />
        ) : <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">Positions</h2>}
        {claimable.length > 0 && claims.wrongNetwork && <Button onClick={claims.switchNetwork}>Switch your wallet to {claims.networkName} to claim</Button>}
        {claimable.length > 1 && !claims.wrongNetwork && (
          <Button onClick={() => void claimAll()} disabled={!claims.ready || progress !== null || busyIds.size > 0} loading={progress !== null}>
            {progress ? `Claiming ${progress.index} of ${progress.total}` : `Claim all ${claimable.length}: ${formatUsd(claimableTotal)}`}
          </Button>
        )}
      </div>

      {data && !nothing && data.source === 'index' && (
        <p role="status" className="rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-ink">Arc could not be read just now, so this is from the last site update. Claims show again as soon as Arc answers.</p>
      )}
      {data && !nothing && data.source !== 'index' && !data.complete && (
        <p role="status" className="text-[13px] text-ink-3">Some markets could not be read just now, so a position may be missing. It is tried again every minute.</p>
      )}
      {error && (
        <div role="alert" className="rounded-2xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-ink">
          {error.message}{' '}
          <button type="button" onClick={() => void refetch()} disabled={isFetching} className="font-medium underline underline-offset-2">Try again</button>
        </div>
      )}
      {isPending && !error && <div className="space-y-2" role="status" aria-label="Loading your positions"><Skeleton className="h-14" /><Skeleton className="h-14" /><Skeleton className="h-14" /></div>}

      {data && !nothing && (showHistory
        ? <HistoryList entries={history} explorer={trade.explorer} {...shared} />
        : <PositionsTable positions={positions} {...shared} />)}
      {/* After a failed read the message above already has "Try again", and an older empty answer proves nothing. */}
      {nothing && !error && (!allRead
        ? <NotAllRead address={address} onRetry={() => void refetch()} busy={isFetching} />
        : history?.length
          ? <EmptyState title="No open positions" body="The markets you finished are in your history, with their results." action={<Button variant="secondary" onClick={() => setView('history')}>Show history</Button>} />
          : <NoTrades address={address} network={trade.chain.name} usingAccount={usingAccount} hasHistory={history !== null} olderPools={trade.version === 'v3' ? 0 : pools?.length ?? null} />)}
    </section>
  );
}
