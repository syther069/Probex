'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { formatUnits, type Address } from 'viem';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { runClaimAll, sendClaim, type ClaimItem } from '@/lib/v2_1-claim';
import { isUserCancel } from '@/lib/user-cancel';
import type { PortfolioPosition } from '@/lib/v2_1-portfolio';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import { claimCalls } from '@/lib/account/calls';
import { describeSendResult } from '@/lib/account/quote';
import { networkPath } from '@/lib/network-selection';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { useArcUsdcBalance, useRefreshUsdcBalance } from '@/hooks/useArcUsdcBalance';
import { useWallet } from '@/hooks/useWallet';
import Button from '@/components/ui/Button';
import Chip from '@/components/ui/Chip';
import EmptyState from '@/components/ui/EmptyState';
import Skeleton from '@/components/ui/Skeleton';
import { StatCard } from '@/components/ui/StatCard';
import { Coins, Trend, Trophy, Wallet } from '@/components/ui/icons';
import { Table, Td, Th, Tr } from '@/components/ui/Table';
import { cx } from '@/components/ui/cx';
import { formatCents, formatUsd, formatUsdc } from '@/components/ui/format';
import { orderPositions } from './orderPositions';
import { formatDateTime } from '@/lib/format-time';

type ApiResponse = {
  enabled?: boolean;
  source?: string;
  complete?: boolean;
  error?: string;
  positions?: PortfolioPosition[];
};

const toNumber = (raw: string | null): number | null => (raw === null ? null : Number(formatUnits(BigInt(raw), 6)));

function stageText(position: PortfolioPosition, nowSec: number): string {
  switch (position.stage) {
    case 'trading': return 'Trading';
    case 'closed': return 'Closed, waiting for the result';
    case 'proposed': {
      if (position.disputeDeadline === null) return 'Result proposed, under dispute';
      const when = formatDateTime(position.disputeDeadline * 1000);
      return position.disputeDeadline > nowSec ? `Result proposed, dispute window ends ${when}` : 'Result proposed, dispute window over, waiting to settle';
    }
    case 'resolved': return position.outcome === 'YES' || position.outcome === 'NO' ? `Resolved: ${position.outcome}` : 'Resolved';
    case 'voided': return 'Voided, tokens redeem at half value';
  }
}

/** YES and NO positions of V2.1 and V3 markets, on the page's network. */
export default function V21Positions() {
  const trade = useTradeNetwork();
  const { testnet } = trade;
  const v3 = trade.version === 'v3';
  const { address: walletAddress } = useAccount();
  // With Probex accounts on, positions and claims belong to the signed-in account. Not on mainnet yet (trade-network.ts).
  const probexAccount = useProbexAccount();
  const usingAccount = trade.accounts && probexAccount.address !== null;
  const address = usingAccount ? probexAccount.address ?? undefined : walletAddress;
  const publicClient = usePublicClient({ chainId: trade.chain.id });
  const { data: walletClient } = useWalletClient();
  const { isWrongNetwork, switchChain } = useWallet();
  const walletUsdc = useArcUsdcBalance(v3 ? address : undefined).erc20Raw;
  const refreshBalance = useRefreshUsdcBalance();
  const [positions, setPositions] = useState<PortfolioPosition[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nowSec, setNowSec] = useState(0);
  // Markets claimed this session: the index can lag the chain, so hide their claim until the data catches up.
  const [claimedIds, setClaimedIds] = useState<Set<string>>(new Set());
  const [source, setSource] = useState<string | null>(null);
  const [complete, setComplete] = useState(true);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [allProgress, setAllProgress] = useState<{ index: number; total: number } | null>(null);

  const [refreshKey, setRefreshKey] = useState(0);
  const load = useCallback(() => { setRefreshKey((k) => k + 1); }, []);

  useEffect(() => {
    if (!address) return;
    let live = true;
    fetch(networkPath(`/api/portfolio/v2_1?address=${address}`, trade.id), { cache: 'no-store' })
      .then(async (response) => {
        const body = (await response.json()) as ApiResponse;
        if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
        return body;
      })
      .then((body) => {
        if (!live) return;
        setEnabled(body.enabled !== false);
        setPositions(body.positions ?? []);
        setSource(body.source ?? null);
        setComplete(body.complete !== false);
        setNowSec(Math.floor(Date.now() / 1000));
        setError(null);
      })
      .catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'Positions are unavailable right now'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [address, refreshKey, trade.id]);

  const claimable: ClaimItem[] = positions.flatMap((p) => p.claim && !claimedIds.has(p.marketId) ? [{ marketId: p.marketId, marketAddress: p.marketAddress, claim: p.claim }] : []);
  const claimOne = useCallback(async (item: ClaimItem) => {
    if (usingAccount && address) {
      if (probexAccount.status !== 'signed-in') throw new Error('Reconnect your wallet to claim.');
      const r = await probexAccount.send(claimCalls(item.marketAddress as Address, item.claim, address));
      // A cancelled prompt looks like a wallet rejection so Claim all stops quietly.
      if (r === 'cancelled') throw Object.assign(new Error('User rejected the request'), { name: 'UserRejectedRequestError' });
      const m = describeSendResult(r);
      if (m.kind === 'reverted') throw new Error(m.text);
      if (m.kind === 'pending') toast(m.text);
      setClaimedIds((ids) => new Set(ids).add(item.marketId));
      return r.txHash ?? r.userOpHash;
    }
    if (!walletClient || !publicClient || !address) throw new Error('Connect your wallet to claim.');
    // V3 reads the result and the tokens from the chain again, so it claims what the wallet holds now.
    const hash = v3
      ? (await (await import('@/lib/market-trade')).sendMarketClaim({ trade, market: item.marketAddress as Address, publicClient, walletClient, account: address })).hash
      : await sendClaim({ publicClient, walletClient, account: address, item });
    setClaimedIds((ids) => new Set(ids).add(item.marketId));
    return hash;
  }, [walletClient, publicClient, address, usingAccount, probexAccount, trade, v3]);

  const claimMarket = async (item: ClaimItem) => {
    const toastId = toast.loading('Waiting for wallet confirmation…');
    setBusy((b) => ({ ...b, [item.marketId]: true }));
    try {
      await claimOne(item);
      toast.success(item.claim.kind === 'voided' ? 'Refund claimed' : 'Winnings claimed', { id: toastId });
      load();
    } catch (e) {
      if (isUserCancel(e)) { toast.dismiss(toastId); return; }
      toast.error(`Claim failed: ${e instanceof Error ? e.message : 'Unknown error'}`, { id: toastId });
    } finally {
      setBusy((b) => ({ ...b, [item.marketId]: false }));
      void refreshBalance();
    }
  };

  const claimAll = async () => {
    if (claimable.length === 0 || allProgress) return;
    const toastId = toast.loading(`Claiming 1 of ${claimable.length}…`);
    try {
      const result = await runClaimAll(claimable, claimOne, (p) => {
        setAllProgress({ index: p.index, total: p.total });
        toast.loading(`Claiming ${p.index} of ${p.total}. Confirm in your wallet.`, { id: toastId });
      });
      const parts = [`${result.claimed.length} claimed`];
      if (result.failed.length) parts.push(`${result.failed.length} failed`);
      if (result.stoppedByUser) parts.push(`stopped, ${result.skipped.length + 1} not claimed`);
      const message = parts.join(', ');
      if (result.failed.length) toast.error(message, { id: toastId });
      else if (result.stoppedByUser) toast(message, { id: toastId });
      else toast.success(message, { id: toastId });
    } finally {
      setAllProgress(null);
      void refreshBalance();
      load();
    }
  };

  if (!address || !enabled) return null;

  const claimableTotal = claimable.reduce((sum, item) => sum + BigInt(item.claim.payoutRaw), 0n);
  const sumOf = (pick: (side: NonNullable<PortfolioPosition['yes']>) => string | null) => {
    let total = 0n;
    let known = false;
    for (const p of positions) for (const side of [p.yes, p.no]) {
      const raw = side ? pick(side) : null;
      if (raw !== null) { total += BigInt(raw); known = true; }
    }
    return known ? toNumber(total.toString()) : null;
  };
  const positionsValue = sumOf((s) => s.valueRaw);
  const totalPnl = sumOf((s) => s.pnlRaw);
  const cashRaw = v3 ? walletUsdc : usingAccount ? probexAccount.balance : null;
  const cash = cashRaw === null || cashRaw === undefined ? null : Number(cashRaw) / 1e6;
  const wrongNetwork = v3 && isWrongNetwork;
  const canSend = (walletClient !== undefined || usingAccount) && !wrongNetwork;

  const ordered = orderPositions(positions.map((p) => ({ ...p, claimable: p.claim !== null && !claimedIds.has(p.marketId) })));
  const rows = ordered.flatMap((p) =>
    (['YES', 'NO'] as const).flatMap((name, i) => {
      const side = name === 'YES' ? p.yes : p.no;
      if (!side) return [];
      const first = i === 0 || !p.yes;
      return [{ p, name, side, first }];
    }),
  );

  return (
    <section className="space-y-4" aria-labelledby="v21-positions-heading">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard icon={<Trend size={18} />} label="Positions value" value={formatUsdc(positionsValue, { test: testnet })} hint="What your YES and NO tokens are worth at the current market price, or their settled value." />
        <StatCard icon={<Wallet size={18} />} label="Cash" value={formatUsdc(cash, { test: testnet })} hint={`USDC in your ${v3 ? 'wallet' : 'Probex account'} that is not in a position.`} />
        <StatCard
          icon={<Coins size={18} />}
          label="Profit and loss"
          value={totalPnl === null ? '—' : `${totalPnl > 0 ? '+' : ''}${formatUsdc(totalPnl, { test: testnet })}`}
          tone={totalPnl === null || totalPnl === 0 ? 'neutral' : totalPnl > 0 ? 'success' : 'danger'}
          hint="Value now minus what you paid, less what you sold for, through Probex. Unknown sides are left out."
        />
        <StatCard icon={<Trophy size={18} />} label="Ready to claim" value={formatUsdc(toNumber(claimableTotal.toString()), { test: testnet })} tone={claimable.length ? 'success' : 'neutral'} hint="Payouts and refunds from settled or voided markets that you have not claimed yet." />
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3 pt-2">
        <div>
          <h2 id="v21-positions-heading" className="text-[18px] font-semibold tracking-[-0.02em] text-ink">Positions</h2>
          <p className="mt-1 max-w-reading text-[13.5px] text-ink-3">
            Value is at the current market price.
            {source === 'arc-chain' && !v3 ? ' Balances are read from the chain while the index catches up.' : ''}
            {complete ? '' : ' Some markets could not be read just now, so a position may be missing. Reload the page to try again.'}
          </p>
        </div>
        {claimable.length > 0 && wrongNetwork && (
          <Button onClick={() => switchChain({ chainId: trade.chain.id })}>Switch your wallet to {trade.chain.name} to claim</Button>
        )}
        {claimable.length > 0 && !wrongNetwork && (
          <Button onClick={claimAll} disabled={allProgress !== null || !canSend} loading={allProgress !== null}>
            {allProgress
              ? `Claiming ${allProgress.index} of ${allProgress.total}`
              : `Claim all (${claimable.length}, ${formatUsdc(toNumber(claimableTotal.toString()), { test: testnet })})`}
          </Button>
        )}
      </div>

      {loading ? (
        <div className="space-y-2" aria-hidden>
          <Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" />
        </div>
      ) : error ? (
        <div role="alert" className="rounded-2xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-ink">
          {error}{' '}
          <button type="button" onClick={() => { setLoading(true); load(); }} className="font-medium underline underline-offset-2">Try again</button>
        </div>
      ) : positions.length === 0 ? (
        <EmptyState title="No positions yet" body="Buy YES or NO on a market and it shows up here." action={<Button variant="secondary" href="/markets">Browse markets</Button>} />
      ) : (
        <div className="overflow-hidden rounded-2xl border border-rule/80 bg-panel shadow-card dark:shadow-none">
          <Table>
            <thead className="border-b border-rule">
              <tr>
                <Th>Market</Th>
                <Th>Side</Th>
                <Th numeric className="hidden md:table-cell">Shares</Th>
                <Th numeric className="hidden lg:table-cell">Avg price</Th>
                <Th numeric className="hidden lg:table-cell">Price now</Th>
                <Th numeric>Value</Th>
                <Th numeric className="hidden sm:table-cell">P&amp;L</Th>
                <Th className="text-right"><span className="sr-only">Action</span></Th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ p, name, side, first }) => {
                const shares = toNumber(side.tokensRaw);
                const cost = toNumber(side.costRaw);
                const pnl = toNumber(side.pnlRaw);
                const yesNow = p.yesPriceMicro === null ? null : Number(p.yesPriceMicro) / 1e6;
                const priceNow = yesNow === null || p.stage === 'resolved' || p.stage === 'voided' ? null : name === 'YES' ? yesNow : 1 - yesNow;
                const avg = cost !== null && shares !== null && shares > 0 && cost > 0 ? cost / shares : null;
                const claimed = claimedIds.has(p.marketId);
                return (
                  <Tr key={`${p.marketId}-${name}`} className={p.claimable ? 'bg-success/5' : undefined}>
                    <Td className="min-w-[150px] max-w-[420px] sm:min-w-[200px]">
                      {first ? (
                        <>
                          <Link href={`/market/${p.marketId}`} className="line-clamp-2 break-words font-medium text-ink hover:underline">
                            {p.question ?? p.marketId}
                          </Link>
                          <p className="mt-0.5 text-xs text-ink-3">{stageText(p, nowSec)}</p>
                        </>
                      ) : (
                        <span className="sr-only">{p.question ?? p.marketId}</span>
                      )}
                    </Td>
                    <Td><Chip tone={name === 'YES' ? 'yes' : 'no'}>{name}</Chip></Td>
                    <Td numeric className="hidden md:table-cell">{shares === null ? '—' : shares.toFixed(2)}</Td>
                    <Td numeric className="hidden lg:table-cell">{formatCents(avg)}</Td>
                    <Td numeric className="hidden lg:table-cell">{formatCents(priceNow)}</Td>
                    <Td numeric>{formatUsd(toNumber(side.valueRaw))}</Td>
                    <Td numeric className={cx('hidden sm:table-cell', pnl !== null && pnl > 0 && 'text-success', pnl !== null && pnl < 0 && 'text-danger')}>
                      {pnl === null ? '—' : `${pnl > 0 ? '+' : pnl < 0 ? '−' : ''}${formatUsd(Math.abs(pnl))}`}
                    </Td>
                    <Td className="text-right">
                      {first && p.claim && claimed && <span className="text-xs text-success">Claimed. Updating…</span>}
                      {first && p.claim && !claimed && (
                        <Button
                          size="sm"
                          onClick={() => void claimMarket({ marketId: p.marketId, marketAddress: p.marketAddress, claim: p.claim! })}
                          disabled={!!busy[p.marketId] || allProgress !== null || !canSend}
                          loading={!!busy[p.marketId]}
                        >
                          {`${p.claim.kind === 'voided' ? 'Claim refund' : 'Claim'} ${formatUsd(toNumber(p.claim.payoutRaw))}`}
                        </Button>
                      )}
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        </div>
      )}
    </section>
  );
}
