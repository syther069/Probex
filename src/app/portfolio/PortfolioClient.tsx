'use client';

import ConnectWalletButton from '@/components/wallet/ConnectWalletButton';
import { tradingDesign } from '@/components/layout/TradingDesign';

import React, { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import PageContainer from '@/components/layout/PageContainer';
import V21Positions from './V21Positions';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import { ARCSIGNAL_ADDRESS, ARCSIGNAL_ABI, arcChain } from '@/lib/contracts';
import type { Market } from '@/lib/types';
import { positionLabel } from '@/lib/market-display';
import { archivedMarketNote, ARCHIVED_NOTE_V1 } from '@/lib/public-markets';
import { decodeEventLog, formatUnits } from 'viem';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { TrendingUp, TrendingDown, Clock, Trophy, Coins, BarChart3, AlertCircle, ExternalLink, RefreshCw } from 'lucide-react';

// ─── Types ────────────────────────────────────────────────────────────────────
interface Position {
  /** followToken / aiPick come from the portfolio API (sideTokens) for YES/NO position labels. */
  market: Market & { followToken?: 'YES' | 'NO'; aiPick?: 'YES' | 'NO' | null };
  side: 0 | 1;           // 0 = FOLLOW, 1 = FADE
  stakeRaw: bigint;       // raw USDC units (6 decimals)
  stakeUsdc: number;      // human-readable
  claimed: boolean;
  // derived
  isResolved: boolean;
  outcome: number;        // 0=unresolved, 1=follow wins, 2=fade wins
  userWon: boolean | null;
  payout: number;         // what they get back if they won (stake + profit)
  netPnl: number;         // +profit or -stake
  isCancelled: boolean;
  refundable: boolean;
}

type Tab = 'open' | 'resolved' | 'all';

const PENDING_STAKES_KEY = 'arcsignal:portfolio:pending-stakes';
type PendingStake = { address: string; marketId: string; txHash: string; createdAt: string };

const PORTFOLIO_CACHE_TTL_MS = 120_000;
const PORTFOLIO_CACHE_MAX_ENTRIES = 20;
const portfolioMemoryCache = new Map<string, { positions: Position[]; timestamp: number }>();

function readPortfolioCache(address: string) {
  const key = address.toLowerCase();
  const cached = portfolioMemoryCache.get(key);
  if (!cached) return undefined;
  if (Date.now() - cached.timestamp >= PORTFOLIO_CACHE_TTL_MS) {
    portfolioMemoryCache.delete(key);
    return undefined;
  }
  portfolioMemoryCache.delete(key);
  portfolioMemoryCache.set(key, cached);
  return cached;
}

function writePortfolioCache(address: string, positions: Position[]) {
  const key = address.toLowerCase();
  portfolioMemoryCache.delete(key);
  while (portfolioMemoryCache.size >= PORTFOLIO_CACHE_MAX_ENTRIES) {
    const oldestKey = portfolioMemoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    portfolioMemoryCache.delete(oldestKey);
  }
  portfolioMemoryCache.set(key, { positions, timestamp: Date.now() });
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function PortfolioClient() {
  const { address: walletAddress } = useAccount();
  // With Probex accounts on, the portfolio is the signed-in account's.
  const probexAccount = useProbexAccount();
  const usingAccount = ACCOUNTS_ENABLED && probexAccount.address !== null;
  const address = usingAccount ? probexAccount.address ?? undefined : walletAddress;
  const publicClient = usePublicClient({ chainId: arcChain.id });
  const { data: walletClient } = useWalletClient();

  const [positions, setPositions] = useState<Position[]>(() =>
    typeof window !== 'undefined' && address
      ? readPortfolioCache(address)?.positions ?? []
      : [],
  );
  const [loading, setLoading] = useState(() =>
    typeof window !== 'undefined' && address ? !readPortfolioCache(address) : true,
  );
  const [activeTab, setActiveTab] = useState<Tab>('open');
  const [claiming, setClaiming] = useState<Record<string, boolean>>({});
  const [claimTxHashes, setClaimTxHashes] = useState<Record<string, string>>({});
  const hasLoadedRef = useRef(false);
  const confirmedPositionsRef = useRef<Record<string, Position>>({});
  const activeAddressRef = useRef(address);
  activeAddressRef.current = address;
  const fetchPromiseRef = useRef<{ key: string; promise: Promise<void> } | null>(null);

  // ─── Fetch this wallet's positions with a cache and authoritative reads ────
  const loadPortfolio = useCallback(async () => {
    if (!address) {
      setLoading(false);
      return;
    }

    const isCurrentAddress = () => activeAddressRef.current?.toLowerCase() === address.toLowerCase();

    let pendingStake: PendingStake | null = null;
    try {
      const pending = JSON.parse(localStorage.getItem(PENDING_STAKES_KEY) ?? '[]') as Array<Partial<PendingStake>>;
      const candidate = pending.find((item): item is PendingStake =>
        typeof item.address === 'string'
        && item.address.toLowerCase() === address.toLowerCase()
        && typeof item.marketId === 'string'
        && typeof item.txHash === 'string'
        && typeof item.createdAt === 'string'
        && Date.now() - Number(item.createdAt) < 24 * 60 * 60 * 1000
      );
      pendingStake = candidate ?? null;
    } catch {
      pendingStake = null;
    }

    // Neon is the fast read model. A pending transaction uses the confirmed
    // receipt directly so the UI does not wait for the background indexer.
    try {
      const query = new URLSearchParams({ address });
      const alreadyConfirmed = pendingStake
        ? confirmedPositionsRef.current[pendingStake.marketId]
        : undefined;
      if (pendingStake?.txHash && !alreadyConfirmed) query.set('txHash', pendingStake.txHash);
      const indexedResponse = await fetch(`/api/portfolio?${query.toString()}`, { cache: 'no-store' });
      const indexed = (await indexedResponse.json()) as {
          source?: string;
          complete?: boolean;
          error?: string;
          positions?: Array<{
            marketId: string;
            side: 0 | 1;
            stakeRaw: string;
            stakeUsdc: number;
            claimed: boolean;
            isResolved: boolean;
            outcome: number;
            userWon: boolean | null;
            payout: number;
            netPnl: number;
            refundable?: boolean;
            market: {
              marketId: string;
              category: string;
              question: string;
              resolutionTime: number;
              followPool: string;
              fadePool: string;
              resolved: boolean;
              outcome: number;
              status?: string;
              followToken?: 'YES' | 'NO';
              aiPick?: 'YES' | 'NO' | null;
            };
          }>;
        };
      if (!indexedResponse.ok) {
        throw new Error(indexed.error || `Portfolio request failed (${indexedResponse.status})`);
      }

      if (Array.isArray(indexed.positions)) {
          const mappedPositions = indexed.positions.map((position) => ({
              ...position,
              stakeRaw: BigInt(position.stakeRaw),
              market: {
                ...position.market,
                category: position.market.category === 'FOOTBALL' ? 'FOOTBALL' : 'CRYPTO',
                followPool: BigInt(position.market.followPool),
                fadePool: BigInt(position.market.fadePool),
                outcome: position.market.outcome === 1 ? 'FOLLOW' : position.market.outcome === 2 ? 'FADE' : 'PENDING',
                status: position.market.resolved ? (position.market.outcome === 0 ? 'CANCELLED' : 'RESOLVED') : 'OPEN',
              },
              isCancelled: position.isResolved && position.outcome === 0,
              refundable: position.refundable === true,
            } as Position));

          // Keep a confirmed on-chain position in memory while Neon/background
          // indexing catches up. A stale database response must not erase it.
          if (indexed.source === 'onchain' && pendingStake && mappedPositions.length > 0) {
            const confirmed = mappedPositions.find(
              (position) => position.market.marketId === pendingStake?.marketId,
            );
            if (confirmed) confirmedPositionsRef.current[confirmed.market.marketId] = confirmed;
          }

          const pendingPositions = Object.values(confirmedPositionsRef.current);
          const serverMarketIds = new Set(mappedPositions.map((position) => position.market.marketId));
          const serverHasConfirmedPosition = pendingPositions.some((position) => serverMarketIds.has(position.market.marketId));

          if (indexed.source !== 'onchain' && serverHasConfirmedPosition) {
            for (const position of pendingPositions) {
              if (serverMarketIds.has(position.market.marketId)) {
                delete confirmedPositionsRef.current[position.market.marketId];
              }
            }
            try {
              const pending = JSON.parse(localStorage.getItem(PENDING_STAKES_KEY) ?? '[]') as Array<{ marketId?: string }>;
              localStorage.setItem(
                PENDING_STAKES_KEY,
                JSON.stringify(pending.filter((item) => !item.marketId || !serverMarketIds.has(item.marketId))),
              );
            } catch {
              // Ignore storage cleanup failures.
            }
          }

          const positionsToShow = indexed.source === 'onchain'
            ? mappedPositions
            : [
                ...mappedPositions,
                ...Object.values(confirmedPositionsRef.current).filter(
                  (position) => !serverMarketIds.has(position.market.marketId),
                ),
              ];

          // An explicitly complete empty response is authoritative. If the
          // server reports an incomplete chain scan, preserve the current view
          // and let the polling effect retry instead of displaying false zeroes.
          if (!isCurrentAddress()) return;
          setPositions(positionsToShow);
          writePortfolioCache(address, positionsToShow);
          hasLoadedRef.current = true;
          setLoading(false);
          return;
      }

      if (pendingStake) {
        // The transaction may still be propagating to the server RPC.
        // Retry with the same receipt on the next polling cycle.
        setLoading(false);
        return;
      }
    } catch (error) {
      console.warn('Portfolio API unavailable:', error);
      hasLoadedRef.current = true;
      setLoading(false);
    }
  }, [address]);

  const fetchPortfolio = useCallback(async () => {
    const key = address?.toLowerCase() ?? 'disconnected';
    if (fetchPromiseRef.current?.key === key) return fetchPromiseRef.current.promise;
    const request = loadPortfolio();
    fetchPromiseRef.current = { key, promise: request };
    try {
      await request;
    } finally {
      if (fetchPromiseRef.current?.promise === request) fetchPromiseRef.current = null;
    }
  }, [address, loadPortfolio]);

  useEffect(() => {
    if (!address) {
      setPositions([]);
      setLoading(false);
      return;
    }
    const cached = readPortfolioCache(address);
    setPositions(cached?.positions ?? []);
    setLoading(!cached);
  }, [address]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (document.visibilityState === 'visible') await fetchPortfolio();
      if (!cancelled) timer = setTimeout(() => void poll(), 60_000);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [fetchPortfolio]);

  useEffect(() => {
    const refreshOnFocus = () => {
      if (document.visibilityState === 'visible') void fetchPortfolio();
    };
    window.addEventListener('focus', refreshOnFocus);
    document.addEventListener('visibilitychange', refreshOnFocus);
    return () => {
      window.removeEventListener('focus', refreshOnFocus);
      document.removeEventListener('visibilitychange', refreshOnFocus);
    };
  }, [fetchPortfolio]);

  // ─── Claim Handler ──────────────────────────────────────────────────────────
  const handleClaim = useCallback(async (marketId: string) => {
    if (usingAccount) { toast('Claim your results from the positions list above.'); return; }
    if (!walletClient || !publicClient || !address) return;
    const toastId = toast.loading('Waiting for wallet confirmation…');
    try {
      setClaiming(p => ({ ...p, [marketId]: true }));
      const { request } = await publicClient.simulateContract({
        account: address,
        address: ARCSIGNAL_ADDRESS,
        abi: ARCSIGNAL_ABI,
        functionName: 'claimWinnings',
        args: [marketId],
      });
      const hash = await walletClient.writeContract(request);
      toast.loading('Finalizing on Arc…', { id: toastId });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success' || receipt.to?.toLowerCase() !== ARCSIGNAL_ADDRESS.toLowerCase()) {
        throw new Error('The claim transaction was not finalized successfully on Probex. No funds were claimed.');
      }
      const hasMatchingClaimEvent = receipt.logs.some((log) => {
        if (log.address.toLowerCase() !== ARCSIGNAL_ADDRESS.toLowerCase()) return false;
        try {
          const decoded = decodeEventLog({ abi: ARCSIGNAL_ABI, data: log.data, topics: log.topics });
          if (decoded.eventName !== 'Claimed' && decoded.eventName !== 'Refunded') return false;
          const args = decoded.args as { marketId: string; user: string; amount: bigint };
          return args.marketId === marketId
            && args.user.toLowerCase() === address.toLowerCase()
            && args.amount > 0n;
        } catch {
          return false;
        }
      });
      if (!hasMatchingClaimEvent) {
        throw new Error('The finalized transaction did not contain the expected Probex claim event.');
      }
      setClaimTxHashes(prev => ({ ...prev, [marketId]: hash }));

      // Optimistically mark position as claimed so UI updates instantly
      setPositions(prev => prev.map(p =>
        p.market.marketId === marketId && (p.userWon === true || p.refundable)
          ? { ...p, claimed: true }
          : p
      ));

      const wasRefund = positions.some((position) => position.market.marketId === marketId && position.refundable);
      toast.success(wasRefund ? 'Refund claimed!' : 'Winnings claimed!', { id: toastId });
      // Background refresh for full data sync
      fetchPortfolio();
    } catch (err: any) {
      console.error('Claim failed:', err);
      const raw = err?.shortMessage || err?.message || 'Unknown error';
      const lower = raw.toLowerCase();
      let friendly = raw;
      if (lower.includes('user rejected') || lower.includes('rejected the request'))
        friendly = 'You rejected the transaction in your wallet.';
      else if (lower.includes('already claimed'))
        friendly = 'Already claimed — winnings were already withdrawn.';
      else if (lower.includes('no winning stake'))
        friendly = 'No winning stake found for this market.';
      else if (lower.includes('not resolved'))
        friendly = "Market hasn't been resolved yet.";
      else if (lower.includes('reverted'))
        friendly = 'Transaction failed on-chain. You may have already claimed.';
      toast.error(friendly, { id: toastId });
    } finally {
      setClaiming(p => ({ ...p, [marketId]: false }));
    }
  }, [usingAccount, walletClient, publicClient, address, fetchPortfolio, positions]);

  // ─── Stats ──────────────────────────────────────────────────────────────────
  const stats = useMemo(() => {
    let totalStaked = 0;
    let totalPnl = 0;
    let wins = 0;
    let resolved = 0;
    let unclaimed = 0;
    let openCount = 0;

    positions.forEach(p => {
      totalStaked += p.stakeUsdc;
      if (!p.isResolved || ((p.userWon || p.refundable) && !p.claimed)) openCount++;
      if (p.isResolved && !p.isCancelled && p.userWon !== null) {
        resolved++;
        totalPnl += p.netPnl;
        if (p.userWon) {
          wins++;
          if (!p.claimed) unclaimed += p.payout;
        }
      }
    });

    const winRate = resolved > 0 ? (wins / resolved) * 100 : 0;
    return { totalStaked, totalPnl, winRate, unclaimed, wins, resolved, openCount };
  }, [positions]);

  // ─── Filtered Positions ─────────────────────────────────────────────────────
  const displayed = useMemo(() => {
    if (activeTab === 'open')     return positions.filter(p => !p.isResolved || (p.isResolved && (p.userWon || p.refundable) && !p.claimed));
    if (activeTab === 'resolved') return positions.filter(p => p.isResolved);
    return positions;
  }, [positions, activeTab]);

  const archivedDisplayed = useMemo(() => displayed.filter((pos) => archivedMarketNote(pos.market) !== null), [displayed]);

  const renderGroups = (list: Position[]) => (['action', 'open', 'history'] as const).map((group) => {
    const groupPositions = list.filter((pos) => group === 'action'
      ? pos.isResolved && pos.userWon === true && !pos.claimed
      : group === 'open' ? !pos.isResolved
      : pos.isResolved && !(pos.userWon === true && !pos.claimed));
    if (groupPositions.length === 0) return null;
    const title = group === 'action' ? 'Needs action' : group === 'open' ? 'Awaiting resolution' : 'Settlement history';
    return <section key={group} className="space-y-3">
      <div className="flex items-center gap-3"><h3 className="font-[family-name:var(--font-jetbrains-mono)] text-[13px] uppercase tracking-[0.18em] text-[#b0abb5]">{title}</h3><span className="text-[13px] text-[#b0abb5]">{groupPositions.length}</span></div>
      {groupPositions.map(pos => <PositionCard key={`${pos.market.marketId}-${pos.side}`} pos={pos} onClaim={handleClaim} claiming={!!claiming[pos.market.marketId]} claimTxHash={claimTxHashes[pos.market.marketId]} />)}
    </section>;
  });

  // ─── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className={`${tradingDesign} flex min-h-screen bg-[#131313] text-[#f1eef4]`}>
      <PageContainer padded={false} className="pt-8 pb-20 flex-1 min-w-0">
        <div className="max-w-[1440px] mx-auto w-full px-4 md:px-8">

        {/* Header */}
        <div className="mb-8">
          <h1 className="font-[family-name:var(--font-hanken)] text-3xl font-semibold text-[#f1eef4] mb-1">Portfolio</h1>
          <p className="font-[family-name:var(--font-jetbrains-mono)] text-xs text-[#b0abb5] tracking-widest uppercase">
            On-Chain Positions · {address ? `${address.slice(0,6)}…${address.slice(-4)}` : 'Not connected'}
          </p>
        </div>

        {address && <V21Positions key={address} />}

        {!address ? (
          <div className="flex flex-col items-center justify-center py-24 gap-4 text-center">
            <div className="w-16 h-16 rounded-full bg-[#1c1b1b] border border-[#403947] flex items-center justify-center">
              <AlertCircle size={28} className="text-[#b0abb5]" />
            </div>
            <p className="font-[family-name:var(--font-hanken)] text-lg text-[#f1eef4]">Connect your wallet</p>
            <p className="font-[family-name:var(--font-jetbrains-mono)] text-xs text-[#b0abb5]">to view your positions</p>
            <ConnectWalletButton />
          </div>
        ) : loading ? (
          <>
            {/* ── Stats Bar Skeleton ─────────────────────────────────────────────────── */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-8">
               {Array.from({length: 4}).map((_, i) => (
                 <div key={i} className="rounded-xl border border-[#403947] bg-[#1c1b1b] p-5 h-[100px] animate-pulse" />
               ))}
            </div>

            {/* ── Tabs Skeleton ──────────────────────────────────────────────────────── */}
            <div className="flex items-center border border-[#403947] rounded-lg overflow-hidden mb-6 w-fit animate-pulse bg-[#1c1b1b]">
               <div className="w-24 h-9 border-r border-[#403947]" />
               <div className="w-32 h-9 border-r border-[#403947]" />
               <div className="w-20 h-9" />
            </div>

            {/* ── Positions List Skeleton ────────────────────────────────────────────── */}
            <div className="flex flex-col gap-3">
               {Array.from({length: 3}).map((_, i) => (
                 <div key={i} className="rounded-xl border border-[#403947] bg-[#1c1b1b] p-5 h-[146px] animate-pulse" />
               ))}
            </div>
          </>
        ) : (
          <>
            {/* ── Stats Bar (Unified Analytics Design System) ─────────────────────────────────── */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-8">
              <StatCardCustom
                title="Total Staked"
                value={`${stats.totalStaked.toFixed(2)} USDC`}
                icon={<Coins size={16} />}
                accent={{ color: '#ddb7ff', bg: 'rgba(221,183,255,0.09)' }}
              />
              <StatCardCustom
                title="Net P&L"
                value={`${stats.totalPnl >= 0 ? '+' : ''}${stats.totalPnl.toFixed(2)} USDC`}
                icon={stats.totalPnl >= 0 ? <TrendingUp size={16} /> : <TrendingDown size={16} />}
                accent={{
                  color: stats.totalPnl >= 0 ? '#4fdbc8' : '#ffb4ab',
                  bg: stats.totalPnl >= 0 ? 'rgba(79,219,200,0.09)' : 'rgba(255,180,171,0.09)'
                }}
              />
              <StatCardCustom
                title="Win Rate"
                value={`${stats.winRate.toFixed(1)}%`}
                icon={<Trophy size={16} />}
                accent={{ color: '#f2c66d', bg: 'rgba(242,198,109,0.09)' }}
              />
              <StatCardCustom
                title="Unclaimed"
                value={`${stats.unclaimed.toFixed(2)} USDC`}
                icon={<BarChart3 size={16} />}
                accent={{ color: '#4fdbc8', bg: 'rgba(79,219,200,0.09)' }}
              />
            </div>

            {/* ── Tabs (Unified Primary Palette) ──────────────────────────────────────── */}
            <div className="flex items-center gap-0 border border-[#403947] rounded-lg overflow-hidden mb-6 w-fit bg-[#1c1b1b]">
              {(['open', 'resolved', 'all'] as Tab[]).map(tab => (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  aria-pressed={activeTab === tab}
                  className={`min-h-[44px] px-5 py-2.5 font-[family-name:var(--font-jetbrains-mono)] text-xs uppercase tracking-widest transition-all ${
                    activeTab === tab
                      ? 'bg-[#ddb7ff] text-[#240b35] font-bold'
                      : 'bg-transparent text-[#b0abb5] hover:text-[#f1eef4] hover:bg-white/5'
                  }`}
                >
                  {tab === 'open' ? `Open (${stats.openCount})` : tab === 'resolved' ? `Resolved (${stats.resolved})` : `All (${positions.length})`}
                </button>
              ))}
            </div>

            {/* ── Positions List ────────────────────────────────────────────── */}
            {displayed.length === 0 ? (
              <EmptyState tab={activeTab} onRetry={fetchPortfolio} />
            ) : (
              <div className="flex flex-col gap-8">
                {renderGroups(displayed.filter((pos) => archivedMarketNote(pos.market) === null))}
                {archivedDisplayed.length > 0 && (
                  <section className="space-y-4" aria-labelledby="archived-positions-heading">
                    <div className="rounded-xl border border-[#f3a6c8]/30 bg-[#f3a6c8]/10 px-4 py-3">
                      <h2 id="archived-positions-heading" className="font-[family-name:var(--font-jetbrains-mono)] text-[13px] uppercase tracking-[0.18em] text-[#f3a6c8]">Archived Probex markets</h2>
                      <p className="mt-1 text-sm text-[#f3a6c8]">
                        {ARCHIVED_NOTE_V1} Your positions are listed here so you can still see and claim your funds.
                      </p>
                    </div>
                    {renderGroups(archivedDisplayed)}
                  </section>
                )}
              </div>
            )}
          </>
        )}
        </div>
      </PageContainer>
    </div>
  );
}

// ─── Unified StatCard Component ───────────────────────────────────────────────

const StatCardCustom = React.memo(function StatCardCustom({
  title,
  value,
  icon,
  accent,
}: {
  title: string;
  value: string;
  icon: React.ReactNode;
  accent: { color: string; bg: string };
}) {
  return (
    <div
      className="bg-[#1c1b1b] border border-[#403947] relative overflow-hidden flex flex-col h-full rounded-xl p-5"
      style={{ borderTop: `2px solid ${accent.color}` }}
    >
      <div className="flex items-start justify-between mb-3">
        <span className="font-[family-name:var(--font-inter)] text-[0.72rem] font-medium uppercase tracking-[0.1em] text-[#b0abb5]">
          {title}
        </span>
        <span
          className="w-8 h-8 flex items-center justify-center rounded-lg flex-shrink-0"
          style={{ color: accent.color, backgroundColor: accent.bg }}
        >
          {icon}
        </span>
      </div>
      <div className="mt-auto font-[family-name:var(--font-jetbrains-mono)] text-[28px] leading-9 font-medium tracking-tight break-words" style={{ color: accent.color }}>
        {value}
      </div>
    </div>
  );
});

const PositionCard = React.memo(function PositionCard({ pos, onClaim, claiming, claimTxHash }: { pos: Position; onClaim: (id: string) => void; claiming: boolean; claimTxHash?: string }) {
  const isFollow = pos.side === 0;
  // The token this stake backs: follow (0) buys the follow token. Older API responses without it fall back to YES.
  const followToken = pos.market.followToken ?? 'YES';
  const positionToken = isFollow ? followToken : followToken === 'YES' ? 'NO' : 'YES';
  const positionText = positionLabel({ token: positionToken, aiPick: pos.market.aiPick ?? null });
  const marketTitle = pos.market.question || pos.market.marketId;

  const followPoolUsdc = Number(formatUnits(pos.market.followPool as bigint, 6));
  const fadePoolUsdc   = Number(formatUnits(pos.market.fadePool   as bigint, 6));
  const totalPool = followPoolUsdc + fadePoolUsdc;
  const sidePool  = isFollow ? followPoolUsdc : fadePoolUsdc;
  const odds      = sidePool > 0 && totalPool > 0 ? (totalPool / sidePool).toFixed(2) : '—';

  const canClaim = pos.isResolved && (pos.userWon === true || pos.refundable) && !pos.claimed;
  const awaitingResolution = !pos.isResolved && Math.floor(Date.now() / 1000) >= pos.market.resolutionTime;
  const stageLabel = pos.isCancelled ? 'Cancelled' : pos.isResolved ? 'Settled' : awaitingResolution ? 'Awaiting resolution' : 'Open for staking';
  const stageProgress = pos.isResolved || pos.isCancelled ? 100 : awaitingResolution ? 75 : 35;

  return (
    <div className={`rounded-xl border p-5 transition-all ${
      canClaim
        ? 'border-[#4fdbc8]/40 bg-[#4fdbc8]/5 shadow-[0_0_24px_rgba(52,211,153,0.08)]'
        : pos.isResolved && pos.userWon === false
        ? 'border-[#403947] bg-[#131313] opacity-75'
        : 'border-[#403947] bg-[#131313]'
    }`}>
      <div className="flex flex-col gap-4">

        {/* Top row: badges + title */}
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {/* Category */}
            <span className={`px-2 py-0.5 rounded text-[13px] font-[family-name:var(--font-jetbrains-mono)] uppercase tracking-widest border ${
              pos.market.category === 'FOOTBALL'
                ? 'bg-[#ddb7ff]/10 text-[#ddb7ff] border-[#ddb7ff]/20'
                : 'bg-[#ddb7ff]/10 text-[#ddb7ff] border-[#ddb7ff]/20'
            }`}>{pos.market.category}</span>

            {/* Status */}
            {!pos.isResolved && (
              <span className="px-2 py-0.5 rounded text-[13px] font-[family-name:var(--font-jetbrains-mono)] uppercase tracking-widest border border-[#b0abb5]/30 text-[#b0abb5]">
                PENDING
              </span>
            )}
            {pos.isResolved && pos.userWon === true && !pos.claimed && (
              <span className="px-2 py-0.5 rounded text-[13px] font-[family-name:var(--font-jetbrains-mono)] uppercase tracking-widest border border-[#4fdbc8]/30 text-[#4fdbc8] bg-[#4fdbc8]/10">
                WON
              </span>
            )}
            {pos.isResolved && pos.userWon === true && pos.claimed && (
              <span className="px-2 py-0.5 rounded text-[13px] font-[family-name:var(--font-jetbrains-mono)] uppercase tracking-widest border border-[#b0abb5]/30 text-[#b0abb5]">
                CLAIMED
              </span>
            )}
            {pos.isCancelled && (
              <span className="px-2 py-0.5 rounded text-[13px] font-[family-name:var(--font-jetbrains-mono)] uppercase tracking-widest border border-[#f2c66d]/30 text-[#f2c66d] bg-[#f2c66d]/10">{pos.refundable ? 'REFUND AVAILABLE' : pos.claimed ? 'REFUNDED' : 'CANCELLED'}</span>
            )}
            {pos.isResolved && !pos.isCancelled && pos.userWon === false && (
              <span className="px-2 py-0.5 rounded text-[13px] font-[family-name:var(--font-jetbrains-mono)] uppercase tracking-widest border border-[#f3a6c8]/30 text-[#f3a6c8] bg-[#f3a6c8]/10">
                LOST
              </span>
            )}
          </div>

          <div className="flex items-start justify-between gap-4">
            <Link href={`/market/${pos.market.marketId}`} className="hover:text-[#b76dff] transition-colors flex-1">
              <p className="font-[family-name:var(--font-hanken)] font-semibold text-[#f1eef4] text-[18px] leading-[26px]">{marketTitle}</p>
            </Link>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between font-[family-name:var(--font-jetbrains-mono)] text-[13px] uppercase tracking-widest text-[#b0abb5]"><span>Position progress</span><span className="text-[#ddb7ff]">{stageLabel}</span></div>
          <div className="h-1.5 rounded-full bg-[#252229] overflow-hidden"><div className="h-full rounded-full bg-[#ddb7ff]" style={{ width: `${stageProgress}%` }} /></div>
          <p className="text-[13px] text-[#b0abb5]">{pos.isCancelled ? (pos.refundable ? 'This market was cancelled. Claim returns all of your stakes in this market.' : pos.claimed ? 'This market was cancelled and your refund was claimed.' : 'This deployment does not expose participant refunds for cancelled markets.') : pos.isResolved ? 'Settlement is complete.' : `Resolution target: ${new Date(pos.market.resolutionTime * 1000).toLocaleString()}`}</p>
        </div>

        {/* Stats grid */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          <MiniStat label="Position" value={positionText} color={positionToken === 'YES' ? '#4fdbc8' : '#f3a6c8'} />
          <MiniStat label="Staked" value={`${pos.stakeUsdc.toFixed(2)} USDC`} />
          <MiniStat label="Pool Odds" value={`${odds}×`} />
          {pos.isCancelled ? (
            <MiniStat label={pos.refundable ? 'Refund' : 'Settlement'} value={pos.refundable ? `${pos.payout.toFixed(2)} USDC` : pos.claimed ? 'Refunded' : 'Cancelled'} color="#f2c66d" />
          ) : pos.isResolved ? (
            pos.userWon === true ? (
              <MiniStat label="Payout" value={`+${pos.payout.toFixed(2)} USDC`} color="#4fdbc8" />
            ) : (
              <MiniStat label="P&L" value={`-${pos.stakeUsdc.toFixed(2)} USDC`} color="#f3a6c8" />
            )
          ) : (
            <MiniStat label="Est. Payout" value={sidePool > 0 ? `${(pos.stakeUsdc * (totalPool / sidePool)).toFixed(2)} USDC` : '—'} color="#b0abb5" />
          )}
        </div>

        {/* Claim progress reflects the existing wallet and receipt state. */}
        {(canClaim || pos.claimed || claimTxHash) && (
          <ol aria-label="Claim progress" aria-live="polite" className="grid grid-cols-3 gap-2 border-t border-[#403947] pt-4 text-[13px]">
            <li className="text-[#ddb7ff]">1. Review payout</li>
            <li className={claiming ? 'text-[#ddb7ff]' : 'text-[#b0abb5]'}>{claiming ? '2. Confirming…' : '2. Wallet confirmation'}</li>
            <li className={pos.claimed || claimTxHash ? 'text-[#4fdbc8]' : 'text-[#b0abb5]'}>{pos.claimed || claimTxHash ? '3. Confirmed' : '3. Receipt'}</li>
          </ol>
        )}
        {/* Claim button */}
        {canClaim && (
          <button
            onClick={() => onClaim(pos.market.marketId)}
            disabled={claiming}
            className="w-full min-h-[48px] py-3 rounded-lg font-[family-name:var(--font-jetbrains-mono)] text-sm font-bold tracking-widest uppercase transition-all flex items-center justify-center gap-2 disabled:opacity-50"
            style={{
              background: claiming ? '#1c1b1b' : '#ddb7ff',
              color: claiming ? '#b0abb5' : '#240b35',
              boxShadow: 'none',
            }}
          >
            {claiming ? (
              <>
                <span className="w-4 h-4 rounded-full border-2 border-white border-t-transparent animate-spin" />
                Claiming…
              </>
            ) : (
              `${pos.refundable ? 'Claim Refund' : 'Claim Winnings'} (${pos.payout.toFixed(2)} USDC)`
            )}
          </button>
        )}
        {canClaim && (
          <p className="text-center font-mono text-[13px] text-[#b0abb5]">
            Network fee paid in native USDC on Arc.
          </p>
        )}
        {claimTxHash && <Link href={`/transaction/${claimTxHash}`} className="inline-flex min-h-[44px] items-center justify-center gap-2 text-xs text-[#ddb7ff] hover:text-[#f1eef4] transition-colors"><ExternalLink size={13} /> Verify claim transaction</Link>}
      </div>
    </div>
  );
});

const MiniStat = React.memo(function MiniStat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="bg-[#1c1b1b] border border-[#403947] rounded-lg p-3">
      <p className="font-[family-name:var(--font-jetbrains-mono)] text-[13px] text-[#b0abb5] uppercase tracking-widest mb-1">{label}</p>
      <p className="font-[family-name:var(--font-jetbrains-mono)] font-bold text-sm" style={{ color: color || '#f1eef4' }}>{value}</p>
    </div>
  );
});

const EmptyState = React.memo(function EmptyState({ tab, onRetry }: { tab: Tab; onRetry: () => void }) {
  const msgs: Record<Tab, { title: string; sub: string }> = {
    open:     { title: 'No open positions', sub: 'Browse live markets and stake on an AI prediction to get started.' },
    resolved: { title: 'No resolved positions', sub: 'Your past positions will appear here once markets close.' },
    all:      { title: 'No positions yet', sub: 'You have not staked on any markets with this wallet.' },
  };
  const { title, sub } = msgs[tab];
  return (
    <div className="flex flex-col items-center justify-center py-20 gap-4 text-center border border-[#403947] rounded-xl bg-[#131313]">
      <Clock size={36} className="text-[#403947]" />
      <p className="font-[family-name:var(--font-hanken)] text-lg text-[#f1eef4]">{title}</p>
      <p className="font-[family-name:var(--font-jetbrains-mono)] text-xs text-[#b0abb5] max-w-xs">{sub}</p>
      <div className="flex flex-wrap items-center justify-center gap-3 mt-2">
        <Link href="/markets" className="min-h-[44px] inline-flex items-center px-5 py-2.5 rounded-lg bg-[#b76dff] text-[#f1eef4] font-[family-name:var(--font-jetbrains-mono)] text-xs font-bold tracking-widest uppercase hover:opacity-90 transition-opacity">Browse Markets</Link>
        <button onClick={onRetry} className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 rounded-lg border border-[#403947] text-[#ddb7ff] font-[family-name:var(--font-jetbrains-mono)] text-xs font-bold tracking-widest uppercase hover:border-[#b76dff]/50 transition-colors"><RefreshCw size={13} /> Refresh</button>
      </div>
    </div>
  );
});
