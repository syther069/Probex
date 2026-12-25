'use client';

import ConnectWalletButton from '@/components/wallet/ConnectWalletButton';

import React, { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import PageContainer from '@/components/layout/PageContainer';
import V21Positions from './V21Positions';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { ARCSIGNAL_ADDRESS, ARCSIGNAL_ABI, arcChain } from '@/lib/contracts';
import type { Market } from '@/lib/types';
import { positionLabel } from '@/lib/market-display';
import { archivedMarketNote, ARCHIVED_NOTE_V1 } from '@/lib/public-markets';
import { decodeEventLog, formatUnits } from 'viem';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { ExternalLink } from 'lucide-react';
import { Coins, RefreshCw, Trend, Trophy, Wallet } from '@/components/ui/icons';
import PageHeader from '@/components/layout/PageHeader';
import Button from '@/components/ui/Button';
import Chip, { type ChipTone } from '@/components/ui/Chip';
import EmptyState from '@/components/ui/EmptyState';
import Segmented from '@/components/ui/Segmented';
import Skeleton from '@/components/ui/Skeleton';
import { StatCard } from '@/components/ui/StatCard';
import { cx } from '@/components/ui/cx';
import { formatUsdc } from '@/components/ui/format';
import { activeArcNetwork, activeArcNetworkId } from '@/lib/arc-network';
import { formatDateTime } from '@/lib/format-time';

const testnet = activeArcNetworkId === 'testnet';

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
/** The portfolio of the page's network. V3 has no pool stakes from the first version, and only the connected wallet trades. */
export default function PortfolioClient() {
  return useTradeNetwork().version === 'v3' ? <V3Portfolio /> : <BuildPortfolio />;
}

function V3Portfolio() {
  const { address } = useAccount();
  const { chain } = useTradeNetwork();
  return (
    <PageContainer className="pt-8 pb-24 md:pb-16">
      <PortfolioHeader address={address} network={chain.name} />
      {address ? <V21Positions key={address} /> : <SignedOut />}
    </PageContainer>
  );
}

function PortfolioHeader({ address, network }: { address?: string; network: string }) {
  return (
    <PageHeader
      title="Portfolio"
      sub={address ? <>Positions held by <span className="font-mono text-[14px] text-ink">{`${address.slice(0, 6)}…${address.slice(-4)}`}</span> on {network}.</> : `Your positions on ${network}.`}
      actions={address ? <Button variant="secondary" href="/markets">Browse markets</Button> : undefined}
    />
  );
}

const SignedOut = () => (
  <EmptyState
    icon={<Wallet size={22} />}
    title="Sign in to see your portfolio"
    body="Your positions, what they are worth and anything ready to claim appear here."
    action={<ConnectWalletButton />}
  />
);

function BuildPortfolio() {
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
      ? pos.isResolved && (pos.userWon === true || pos.refundable) && !pos.claimed
      : group === 'open' ? !pos.isResolved
      : pos.isResolved && !((pos.userWon === true || pos.refundable) && !pos.claimed));
    if (groupPositions.length === 0) return null;
    const title = group === 'action' ? 'Ready to claim' : group === 'open' ? 'Awaiting result' : 'Settled';
    return <section key={group} className="space-y-2">
      <h3 className="flex items-center gap-2 text-sm font-medium text-ink-2">{title}<span className="font-mono text-xs text-ink-3 num">{groupPositions.length}</span></h3>
      {groupPositions.map(pos => <PositionCard key={`${pos.market.marketId}-${pos.side}`} pos={pos} onClaim={handleClaim} claiming={!!claiming[pos.market.marketId]} claimTxHash={claimTxHashes[pos.market.marketId]} />)}
    </section>;
  });

  // ─── Render ─────────────────────────────────────────────────────────────────
  return (
    <PageContainer className="pt-8 pb-24 md:pb-16">
      <PortfolioHeader address={address} network={activeArcNetwork.name} />

      {!address ? (
        <SignedOut />
      ) : (
        <div className="space-y-10">
          <V21Positions key={address} />

          {(loading || positions.length > 0) && (
            <section aria-labelledby="v1-positions-heading" className="space-y-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 id="v1-positions-heading" className="text-[18px] font-semibold tracking-[-0.02em] text-ink">Earlier pool markets</h2>
                  <p className="mt-1 max-w-reading text-[13.5px] text-ink-3">Follow and Fade stakes from the first version of Probex.</p>
                </div>
                {!loading && (
                  <Segmented
                    label="Show positions"
                    size="sm"
                    value={activeTab}
                    onChange={setActiveTab}
                    items={[
                      { id: 'open', label: `Open ${stats.openCount}` },
                      { id: 'resolved', label: `Resolved ${stats.resolved}` },
                      { id: 'all', label: `All ${positions.length}` },
                    ]}
                  />
                )}
              </div>

              {loading ? (
                <div className="space-y-2" aria-hidden>
                  <Skeleton className="h-20" /><Skeleton className="h-28" /><Skeleton className="h-28" />
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
                    <StatCard icon={<Coins size={18} />} label="Staked" value={formatUsdc(stats.totalStaked, { test: testnet })} hint="Everything you staked in these markets, including settled ones." />
                    <StatCard
                      icon={<Trend size={18} />}
                      label="Net profit and loss"
                      value={`${stats.totalPnl > 0 ? '+' : ''}${formatUsdc(stats.totalPnl, { test: testnet })}`}
                      tone={stats.totalPnl > 0 ? 'success' : stats.totalPnl < 0 ? 'danger' : 'neutral'}
                      hint="Winnings minus lost stakes on settled markets. Cancelled markets are left out."
                    />
                    <StatCard icon={<Trophy size={18} />} label="Win rate" value={stats.resolved > 0 ? `${stats.winRate.toFixed(1)}%` : '—'} hint="Share of your settled positions that won." />
                    <StatCard icon={<Wallet size={18} />} label="Unclaimed" value={formatUsdc(stats.unclaimed, { test: testnet })} tone={stats.unclaimed > 0 ? 'success' : 'neutral'} hint="Winnings you have not claimed yet." />
                  </div>

                  {displayed.length === 0 ? (
                    <EmptyState
                      title={activeTab === 'open' ? 'Nothing open here' : activeTab === 'resolved' ? 'Nothing settled yet' : 'No positions'}
                      body={activeTab === 'open' ? 'All of your earlier pool positions have settled.' : 'Positions appear here once their markets settle.'}
                      action={<Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} onClick={fetchPortfolio}>Refresh</Button>}
                    />
                  ) : (
                    <div className="space-y-6">
                      {renderGroups(displayed.filter((pos) => archivedMarketNote(pos.market) === null))}
                      {archivedDisplayed.length > 0 && (
                        <section className="space-y-3" aria-labelledby="archived-positions-heading">
                          <div className="rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3">
                            <h3 id="archived-positions-heading" className="text-sm font-medium text-ink">Archived Probex markets</h3>
                            <p className="mt-1 text-sm text-ink-2">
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
            </section>
          )}
        </div>
      )}
    </PageContainer>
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
  const odds      = sidePool > 0 && totalPool > 0 ? `${(totalPool / sidePool).toFixed(2)}×` : '—';

  const canClaim = pos.isResolved && (pos.userWon === true || pos.refundable) && !pos.claimed;
  const awaitingResolution = !pos.isResolved && Math.floor(Date.now() / 1000) >= pos.market.resolutionTime;
  const status = STATUS[
    pos.isCancelled ? (pos.refundable ? 'refund' : pos.claimed ? 'refunded' : 'cancelled')
    : !pos.isResolved ? (awaitingResolution ? 'awaiting' : 'open')
    : pos.userWon === true ? (pos.claimed ? 'claimed' : 'won')
    : 'lost'
  ];
  const note = pos.isCancelled
    ? (pos.refundable ? 'This market was cancelled. Claiming returns all of your stakes in it.' : pos.claimed ? 'This market was cancelled and your refund was claimed.' : 'This deployment does not support refunds for cancelled markets.')
    : pos.isResolved ? null : `Result due ${formatDateTime(pos.market.resolutionTime * 1000)}`;

  const fmt = (n: number) => formatUsdc(n, { test: testnet });
  const result = pos.isCancelled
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
      <Link href={`/market/${pos.market.marketId}`} className="mt-2 block break-words text-[15px] font-medium text-ink hover:underline">{marketTitle}</Link>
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
            <Button onClick={() => onClaim(pos.market.marketId)} disabled={claiming} loading={claiming}>
              {claiming ? 'Claiming…' : `${pos.refundable ? 'Claim refund' : 'Claim winnings'} (${fmt(pos.payout)})`}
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
