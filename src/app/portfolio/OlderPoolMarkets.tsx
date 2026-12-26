'use client';

import React, { useCallback, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ExternalLink } from 'lucide-react';
import toast from 'react-hot-toast';
import { decodeEventLog, formatUnits } from 'viem';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import Button from '@/components/ui/Button';
import Chip, { type ChipTone } from '@/components/ui/Chip';
import { cx } from '@/components/ui/cx';
import { formatUsd, formatUsdc } from '@/components/ui/format';
import { useRefreshUsdcBalance } from '@/hooks/useArcUsdcBalance';
import { poolClaimable, type PoolPosition } from '@/hooks/useOlderPools';
import { activeArcNetworkId } from '@/lib/arc-network';
import { ARCSIGNAL_ABI, ARCSIGNAL_ADDRESS, arcChain } from '@/lib/contracts';
import { formatDateTime } from '@/lib/format-time';
import { positionLabel } from '@/lib/market-display';

const testnet = activeArcNetworkId === 'testnet';

/** Stakes shown before "Show more". */
const FIRST = 3;

const REASONS: [string, string][] = [
  ['user rejected', 'You rejected the transaction in your wallet.'],
  ['rejected the request', 'You rejected the transaction in your wallet.'],
  ['already claimed', 'Already claimed. The winnings were withdrawn before.'],
  ['no winning stake', 'No winning stake found for this market.'],
  ['not resolved', 'This market has no result yet.'],
  ['reverted', 'The transaction failed on Arc. You may have claimed already.'],
];

/** Stakes from the first version of Probex. No new ones can be made; what they pay can still be claimed. */
export default function OlderPoolMarkets({ positions, usingAccount, onClaimed }: { positions: PoolPosition[]; usingAccount: boolean; onClaimed: () => void }) {
  const { address } = useAccount();
  const publicClient = usePublicClient({ chainId: arcChain.id });
  const { data: walletClient } = useWalletClient();
  const refreshBalance = useRefreshUsdcBalance();
  const [claiming, setClaiming] = useState<string | null>(null);
  const [claimTx, setClaimTx] = useState<Record<string, string>>({});
  const [all, setAll] = useState(false);

  const claim = useCallback(async (marketId: string) => {
    if (usingAccount) { toast('These stakes belong to the wallet that made them. Connect that wallet to claim.'); return; }
    if (!walletClient || !publicClient || !address) { toast('Reconnect your wallet to claim.'); return; }
    const id = toast.loading('Waiting for wallet confirmation…');
    setClaiming(marketId);
    try {
      const { request } = await publicClient.simulateContract({ account: address, address: ARCSIGNAL_ADDRESS, abi: ARCSIGNAL_ABI, functionName: 'claimWinnings', args: [marketId] });
      const hash = await walletClient.writeContract(request);
      toast.loading('Finalizing on Arc…', { id });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      const paid = receipt.status === 'success' && receipt.logs.some((log) => {
        if (log.address.toLowerCase() !== ARCSIGNAL_ADDRESS.toLowerCase()) return false;
        try {
          const { eventName, args } = decodeEventLog({ abi: ARCSIGNAL_ABI, data: log.data, topics: log.topics });
          if (eventName !== 'Claimed' && eventName !== 'Refunded') return false;
          const event = args as { marketId: string; user: string; amount: bigint };
          return event.marketId === marketId && event.user.toLowerCase() === address.toLowerCase() && event.amount > 0n;
        } catch {
          return false;
        }
      });
      if (!paid) throw new Error('The claim was not confirmed on Arc. No funds were claimed.');
      setClaimTx((all) => ({ ...all, [marketId]: hash }));
      toast.success(positions.some((p) => p.marketId === marketId && p.refundable) ? 'Refund claimed' : 'Winnings claimed', { id });
      void refreshBalance();
      onClaimed();
    } catch (error) {
      const raw = (error as { shortMessage?: string }).shortMessage ?? (error instanceof Error ? error.message : 'Unknown error');
      toast.error(REASONS.find(([part]) => raw.toLowerCase().includes(part))?.[1] ?? raw, { id });
    } finally {
      setClaiming(null);
    }
  }, [usingAccount, walletClient, publicClient, address, positions, refreshBalance, onClaimed]);

  const ready = positions.filter((p) => poolClaimable(p) && !claimTx[p.marketId]).length;
  const ordered = [...positions].sort((a, b) => Number(poolClaimable(b)) - Number(poolClaimable(a)) || b.market.resolutionTime - a.market.resolutionTime);
  // Everything that can be claimed, and at least the newest few; the rest on request.
  const shown = all ? ordered : ordered.slice(0, Math.max(ready, FIRST));
  return (
    <details className="group rounded-2xl border border-rule/80 bg-panel/60" open={ready > 0 || undefined}>
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 rounded-2xl px-5 py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta [&::-webkit-details-marker]:hidden">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">Older pool markets</h2>
        <span className="inline-flex items-center gap-2 text-[13px] text-ink-3">
          {positions.length === 1 ? '1 stake' : `${positions.length} stakes`}{ready ? `, ${ready} to claim` : ''}
          <ChevronDown aria-hidden size={16} className="transition-transform duration-200 group-open:rotate-180" />
        </span>
      </summary>
      <div className="space-y-3 px-5 pb-5">
        <p className="max-w-reading text-[13.5px] text-ink-3">Your stakes from the first version of Probex. Those markets are archived and take no new stakes, but what they pay can still be claimed.</p>
        {shown.map((p) => <PositionCard key={`${p.marketId}-${p.side}`} pos={claimTx[p.marketId] ? { ...p, claimed: true, refundable: false } : p} onClaim={claim} claiming={claiming === p.marketId} claimTxHash={claimTx[p.marketId]} />)}
        {shown.length < ordered.length && <Button variant="secondary" onClick={() => setAll(true)}>Show {ordered.length - shown.length} more</Button>}
      </div>
    </details>
  );
}

const STATUS: Record<string, { label: string; tone: ChipTone }> = {
  open: { label: 'Open', tone: 'neutral' },
  awaiting: { label: 'Awaiting result', tone: 'neutral' },
  won: { label: 'Won', tone: 'success' },
  claimed: { label: 'Claimed', tone: 'neutral' },
  lost: { label: 'Lost', tone: 'danger' },
  refund: { label: 'Refund available', tone: 'warning' },
  refunded: { label: 'Refunded', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'warning' },
};

const PositionCard = React.memo(function PositionCard({ pos, onClaim, claiming, claimTxHash }: { pos: PoolPosition; onClaim: (id: string) => void; claiming: boolean; claimTxHash?: string }) {
  const isFollow = pos.side === 0;
  // The token this stake backs: follow (0) buys the follow token. Older API responses without it fall back to YES.
  const followToken = pos.market.followToken ?? 'YES';
  const positionToken = isFollow ? followToken : followToken === 'YES' ? 'NO' : 'YES';
  const positionText = positionLabel({ token: positionToken, aiPick: pos.market.aiPick ?? null });
  const marketTitle = pos.market.question || pos.marketId;
  const isCancelled = pos.isResolved && pos.outcome === 0;

  const followPoolUsdc = Number(formatUnits(BigInt(pos.market.followPool), 6));
  const fadePoolUsdc   = Number(formatUnits(BigInt(pos.market.fadePool), 6));
  const totalPool = followPoolUsdc + fadePoolUsdc;
  const sidePool  = isFollow ? followPoolUsdc : fadePoolUsdc;
  const odds      = sidePool > 0 && totalPool > 0 ? `${(totalPool / sidePool).toFixed(2)}×` : '—';

  const canClaim = poolClaimable(pos);
  const awaitingResolution = !pos.isResolved && Math.floor(Date.now() / 1000) >= pos.market.resolutionTime;
  const status = STATUS[
    isCancelled ? (pos.refundable ? 'refund' : pos.claimed ? 'refunded' : 'cancelled')
    : !pos.isResolved ? (awaitingResolution ? 'awaiting' : 'open')
    : pos.userWon === true ? (pos.claimed ? 'claimed' : 'won')
    : 'lost'
  ];
  const note = isCancelled
    ? (pos.refundable ? 'This market was cancelled. Claiming returns all of your stakes in it.' : pos.claimed ? 'This market was cancelled and your refund was claimed.' : 'This deployment does not support refunds for cancelled markets.')
    : pos.isResolved ? null : `Result ${awaitingResolution ? 'was due' : 'due'} ${formatDateTime(pos.market.resolutionTime * 1000)}${awaitingResolution ? '. It has not been recorded.' : ''}`;

  const fmt = (n: number) => formatUsdc(n, { test: testnet });
  const result = isCancelled
    ? { label: pos.refundable ? 'Refund' : 'Settlement', value: pos.refundable ? fmt(pos.payout) : pos.claimed ? 'Refunded' : 'Cancelled', cls: 'text-ink' }
    : pos.isResolved
      ? pos.userWon === true
        ? { label: 'Payout', value: `+${fmt(pos.payout)}`, cls: 'text-success' }
        : { label: 'Profit and loss', value: `−${fmt(pos.stakeUsdc)}`, cls: 'text-danger' }
      : { label: 'If it wins', value: sidePool > 0 ? fmt(pos.stakeUsdc * (totalPool / sidePool)) : '—', cls: 'text-ink' };

  return (
    <article className={cx('rounded-2xl border bg-panel p-5 shadow-card transition-[transform,box-shadow] duration-300 ease-out-expo hover:-translate-y-0.5 hover:shadow-lift motion-reduce:transform-none dark:shadow-none sm:p-6', canClaim ? 'border-success/50' : 'border-rule/80', pos.isResolved && pos.userWon === false && 'opacity-80')}>
      <div className="flex flex-wrap items-center gap-2">
        <Chip>{pos.market.category.charAt(0) + pos.market.category.slice(1).toLowerCase()}</Chip>
        <Chip tone={status.tone}>{status.label}</Chip>
      </div>
      <Link href={`/market/${pos.marketId}`} className="mt-2 block break-words text-[15px] font-medium text-ink hover:underline">{marketTitle}</Link>
      {note && <p className="mt-1 text-xs text-ink-3">{note}</p>}

      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-sm md:grid-cols-4">
        <div className="min-w-0"><dt className="text-xs text-ink-3">Position</dt><dd className={cx('mt-0.5 break-words font-medium', positionToken === 'YES' ? 'text-yes' : 'text-no')}>{positionText}</dd></div>
        <div className="min-w-0"><dt className="text-xs text-ink-3">Staked</dt><dd className="mt-0.5 break-words font-mono num text-ink">{fmt(pos.stakeUsdc)}</dd></div>
        <div className="min-w-0"><dt className="text-xs text-ink-3">Pool odds</dt><dd className="mt-0.5 font-mono num text-ink">{odds}</dd></div>
        <div className="min-w-0"><dt className="text-xs text-ink-3">{result.label}</dt><dd className={cx('mt-0.5 break-words font-mono num', result.cls)}>{result.value}</dd></div>
      </dl>

      {(canClaim || claimTxHash) && (
        <div className="mt-4 flex flex-col gap-3 border-t border-rule pt-4 sm:flex-row sm:items-center sm:justify-between">
          <ol aria-label="Claim progress" aria-live="polite" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3">
            <li className="text-ink">1. Review payout</li>
            <li className={claiming ? 'text-ink' : undefined}>{claiming ? '2. Confirming…' : '2. Confirm'}</li>
            <li className={pos.claimed || claimTxHash ? 'text-success' : undefined}>{pos.claimed || claimTxHash ? '3. Confirmed' : '3. Receipt'}</li>
          </ol>
          {canClaim && (
            <Button onClick={() => onClaim(pos.marketId)} disabled={claiming} loading={claiming}>
              {claiming ? 'Claiming…' : `${pos.refundable ? 'Claim refund' : 'Claim'} ${formatUsd(pos.payout)}`}
            </Button>
          )}
          {claimTxHash && (
            <Link href={`/transaction/${claimTxHash}`} className="inline-flex min-h-11 items-center gap-1.5 text-sm text-ink-2 underline-offset-2 hover:text-ink hover:underline">
              <ExternalLink aria-hidden size={14} /> View claim transaction
            </Link>
          )}
        </div>
      )}
    </article>
  );
});
