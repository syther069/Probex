'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { formatUnits, type Address } from 'viem';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { arcChain } from '@/lib/contracts';
import { isUserRejection, runClaimAll, sendClaim, type ClaimItem } from '@/lib/v2_1-claim';
import type { PortfolioPosition } from '@/lib/v2_1-portfolio';
import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import { claimCalls } from '@/lib/account/calls';
import { describeSendResult } from '@/lib/account/quote';

type ApiResponse = {
  enabled?: boolean;
  source?: string;
  complete?: boolean;
  error?: string;
  positions?: PortfolioPosition[];
};

const usdc = (raw: string | null) => (raw === null ? 'n/a' : `${Number(formatUnits(BigInt(raw), 6)).toFixed(2)} USDC`);
const signedUsdc = (raw: string | null) => {
  if (raw === null) return 'n/a';
  const value = Number(formatUnits(BigInt(raw), 6));
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)} USDC`;
};

function stageText(position: PortfolioPosition, nowSec: number): string {
  switch (position.stage) {
    case 'trading': return 'Trading';
    case 'closed': return 'Closed, waiting for the result';
    case 'proposed': {
      if (position.disputeDeadline === null) return 'Result proposed, under dispute';
      const when = new Date(position.disputeDeadline * 1000).toLocaleString();
      return position.disputeDeadline > nowSec ? `Result proposed, dispute window ends ${when}` : 'Result proposed, dispute window over, waiting to settle';
    }
    case 'resolved': return position.outcome === 'YES' || position.outcome === 'NO' ? `Resolved: ${position.outcome}` : 'Resolved';
    case 'voided': return 'Voided, tokens redeem at half value';
  }
}

export default function V21Positions() {
  const { address: walletAddress } = useAccount();
  // With Probex accounts on, positions and claims belong to the signed-in account.
  const probexAccount = useProbexAccount();
  const usingAccount = ACCOUNTS_ENABLED && probexAccount.address !== null;
  const address = usingAccount ? probexAccount.address ?? undefined : walletAddress;
  const publicClient = usePublicClient({ chainId: arcChain.id });
  const { data: walletClient } = useWalletClient();
  const [positions, setPositions] = useState<PortfolioPosition[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nowSec, setNowSec] = useState(0);
  // Markets claimed this session: the index can lag the chain, so hide their claim until the data catches up.
  const [claimedIds, setClaimedIds] = useState<Set<string>>(new Set());
  const [source, setSource] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [allProgress, setAllProgress] = useState<{ index: number; total: number } | null>(null);

  const [refreshKey, setRefreshKey] = useState(0);
  const load = useCallback(() => { setRefreshKey((k) => k + 1); }, []);

  useEffect(() => {
    if (!address) return;
    let live = true;
    fetch(`/api/portfolio/v2_1?address=${address}`, { cache: 'no-store' })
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
        setNowSec(Math.floor(Date.now() / 1000));
        setError(null);
      })
      .catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'Positions are unavailable right now'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [address, refreshKey]);

  const claimable: ClaimItem[] = positions.flatMap((p) => p.claim && !claimedIds.has(p.marketId) ? [{ marketId: p.marketId, marketAddress: p.marketAddress, claim: p.claim }] : []);
  const claimOne = useCallback(async (item: ClaimItem) => {
    if (usingAccount && address) {
      if (probexAccount.status !== 'signed-in') throw new Error('Reconnect your wallet to claim.');
      const r = await probexAccount.send(claimCalls(item.marketAddress as Address, item.claim, address), 'claim');
      // A cancelled prompt looks like a wallet rejection so Claim all stops quietly.
      if (r === 'cancelled') throw Object.assign(new Error('User rejected the request'), { name: 'UserRejectedRequestError' });
      const m = describeSendResult(r);
      if (m.kind === 'reverted') throw new Error(m.text);
      if (m.kind === 'pending') toast(m.text);
      setClaimedIds((ids) => new Set(ids).add(item.marketId));
      return r.txHash ?? r.userOpHash;
    }
    if (!walletClient || !publicClient || !address) throw new Error('Connect your wallet to claim.');
    const hash = await sendClaim({ publicClient, walletClient, account: address, item });
    setClaimedIds((ids) => new Set(ids).add(item.marketId));
    return hash;
  }, [walletClient, publicClient, address, usingAccount, probexAccount]);

  const claimMarket = async (item: ClaimItem) => {
    const toastId = toast.loading('Waiting for wallet confirmation…');
    setBusy((b) => ({ ...b, [item.marketId]: true }));
    try {
      await claimOne(item);
      toast.success(item.claim.kind === 'voided' ? 'Refund claimed' : 'Winnings claimed', { id: toastId });
      load();
    } catch (e) {
      if (isUserRejection(e)) { toast.dismiss(toastId); return; }
      toast.error(`Claim failed: ${e instanceof Error ? e.message : 'Unknown error'}`, { id: toastId });
    } finally {
      setBusy((b) => ({ ...b, [item.marketId]: false }));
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
      load();
    }
  };

  if (!address || !enabled) return null;

  const claimableTotal = claimable.reduce((sum, item) => sum + BigInt(item.claim.payoutRaw), 0n);

  return (
    <section className="mb-10 space-y-4" aria-labelledby="v21-positions-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="v21-positions-heading" className="font-[family-name:var(--font-hanken)] text-xl font-semibold text-[#f1eef4]">Your positions</h2>
          <p className="mt-1 text-xs text-[#b0abb5]">
            Value is at the current market price. Profit and loss counts what you paid and sold for through Probex.
            {source === 'arc-chain' ? ' Balances are read from the chain while the index catches up.' : ''}
          </p>
        </div>
        {claimable.length > 0 && (
          <button
            type="button"
            onClick={claimAll}
            disabled={allProgress !== null || (!walletClient && !usingAccount)}
            className="min-h-[44px] rounded-lg bg-[#ddb7ff] px-5 py-2.5 font-[family-name:var(--font-jetbrains-mono)] text-xs font-bold uppercase tracking-widest text-[#240b35] disabled:opacity-50"
          >
            {allProgress
              ? `Claiming ${allProgress.index} of ${allProgress.total}…`
              : `Claim all (${claimable.length} market${claimable.length === 1 ? '' : 's'}, ${usdc(claimableTotal.toString())})`}
          </button>
        )}
      </div>

      {loading ? (
        <div className="h-[120px] animate-pulse rounded-xl border border-[#403947] bg-[#1c1b1b]" />
      ) : error ? (
        <div role="alert" className="rounded-xl border border-[#f3a6c8]/30 bg-[#f3a6c8]/10 px-4 py-3 text-sm text-[#f3a6c8]">
          {error}{' '}
          <button type="button" onClick={() => { setLoading(true); load(); }} className="underline">Try again</button>
        </div>
      ) : positions.length === 0 ? (
        <div className="rounded-xl border border-[#403947] bg-[#1c1b1b] px-4 py-6 text-sm text-[#b0abb5]">
          No open positions yet. <Link href="/markets" className="text-[#ddb7ff] underline">Browse markets</Link> to take one.
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {positions.map((p) => (
            <article key={p.marketId} className="rounded-xl border border-[#403947] bg-[#1c1b1b] p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <Link href={`/market/${p.marketId}`} className="font-[family-name:var(--font-hanken)] text-base font-semibold text-[#f1eef4] hover:underline">
                    {p.question ?? p.marketId}
                  </Link>
                  <p className="mt-1 text-xs text-[#b0abb5]">{stageText(p, nowSec)}</p>
                </div>
                {p.claim && claimedIds.has(p.marketId) && (
                  <span className="text-xs text-[#4fdbc8]">Claimed. Updating�</span>
                )}
                {p.claim && !claimedIds.has(p.marketId) && (
                  <button
                    type="button"
                    onClick={() => void claimMarket({ marketId: p.marketId, marketAddress: p.marketAddress, claim: p.claim! })}
                    disabled={!!busy[p.marketId] || allProgress !== null || (!walletClient && !usingAccount)}
                    className="min-h-[44px] rounded-lg bg-[#ddb7ff] px-4 py-2 font-[family-name:var(--font-jetbrains-mono)] text-xs font-bold uppercase tracking-widest text-[#240b35] disabled:opacity-50"
                  >
                    {busy[p.marketId] ? 'Claiming…' : `${p.claim.kind === 'voided' ? 'Claim refund' : 'Claim winnings'} (${usdc(p.claim.payoutRaw)})`}
                  </button>
                )}
              </div>
              <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {([['YES', p.yes], ['NO', p.no]] as const).map(([name, side]) => side && (
                  <div key={name} className="rounded-lg border border-[#403947] px-3 py-2">
                    <dt className="font-[family-name:var(--font-jetbrains-mono)] text-[11px] uppercase tracking-widest text-[#b0abb5]">{name} tokens</dt>
                    <dd className="mt-1 text-sm text-[#f1eef4]">
                      {Number(formatUnits(BigInt(side.tokensRaw), 6)).toFixed(2)}
                      <span className="text-[#b0abb5]"> worth {usdc(side.valueRaw)}</span>
                    </dd>
                    <dd className="mt-0.5 text-xs text-[#b0abb5]">
                      Cost {usdc(side.costRaw)} · P&amp;L <span className={side.pnlRaw !== null && BigInt(side.pnlRaw) < 0n ? 'text-[#ffb4ab]' : 'text-[#4fdbc8]'}>{signedUsdc(side.pnlRaw)}</span>
                    </dd>
                  </div>
                ))}
              </dl>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
