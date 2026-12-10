'use client';

import React, { useEffect, useMemo, useState, useCallback } from 'react';
import dynamic from 'next/dynamic';
import PageContainer from '@/components/layout/PageContainer';
import { ExternalLiveMarketCard } from '@/components/markets/ExternalLiveMarketCard';
import { MarketRow, MarketRowHeader } from '@/components/markets/MarketRow';
import LiveActivity from '@/components/markets/LiveActivity';
import Select from '@/components/ui/Select';
import Chip from '@/components/ui/Chip';
import Button from '@/components/ui/Button';
import EmptyState from '@/components/ui/EmptyState';
import type { MarketView, MarketSort } from '@/components/markets/MarketFiltersDrawer';
import { compareMarkets, confidenceScore, externalMarketScore, marketYesShare, MARKET_SORT_LABELS } from '@/lib/market-sort';
import { aiSummary, followSideOf } from '@/lib/market-display';
import { aiPicksYes, sideBuysYes } from '@/lib/market-insight';
import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import { Market, StakeSide } from '@/types';
import type { SerializableMarket } from '@/lib/markets';
import type { ArcSignalLiveMarket, LiveMarketSourceStatus } from '@/lib/markets/liveMarketTypes';
import type { SignalCoverageRecord } from '@/lib/signal-intelligence/types';
import { toUiMarket } from '@/lib/ui-market';
import { useDebounce } from '@/hooks/useDebounce';
import {
  RotateCw,
  Search,
  SlidersHorizontal,
  ArrowRight,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { activeArcNetworkId } from '@/lib/arc-network';
import { usdcUnit } from '@/components/ui/format';

// Dynamically load heavy interactive modals to reduce initial bundle size
const StakeModal = dynamic(() => import('@/components/markets/StakeModal').then((mod) => mod.StakeModal), {
  ssr: false,
});
const MarketFiltersDrawer = dynamic(
  () => import('@/components/markets/MarketFiltersDrawer').then((mod) => mod.MarketFiltersDrawer),
  { ssr: false }
);
const AccountTradeModal = dynamic(
  () => import('@/components/account/AccountTradeModal').then((mod) => mod.AccountTradeModal),
  { ssr: false }
);
const ExternalV2PositionModal = dynamic(
  () => import('@/components/markets/ExternalV2PositionModal').then((mod) => mod.ExternalV2PositionModal),
  { ssr: false }
);

interface MarketsClientProps {
  markets: SerializableMarket[];
  signalCoverage: Record<string, SignalCoverageRecord>;
  liveMarkets: ArcSignalLiveMarket[];
  liveMarketStatuses: LiveMarketSourceStatus[];
}

const TIMEFRAMES = ['5m', '15m', '1h', '4h', '24h'];
const CATEGORIES = ['All Markets', 'Crypto', 'Football', 'Sports', 'Politics', 'Technology', 'Economics', 'Culture'];
const CATEGORY_LABEL_TO_CANONICAL: Record<string, string> = {
  Crypto: 'CRYPTO',
  Football: 'FOOTBALL',
  Sports: 'SPORTS',
  Politics: 'POLITICS',
  Technology: 'TECHNOLOGY',
  Economics: 'ECONOMICS',
  Culture: 'CULTURE',
};
const CATEGORY_LABEL_TO_LIVE: Record<string, ArcSignalLiveMarket['category'] | 'all' | null> = {
  'All Markets': 'all',
  Crypto: 'crypto',
  Politics: 'politics',
  Technology: 'technology',
  Economics: 'economics',
  Football: null,
  Sports: null,
  Culture: null,
};

interface EnrichedMarket extends SerializableMarket {
  totalLiquidityNum: number;
  /** V1 YES-side pool share (0–1); null for V2 or empty pools. */
  yesShare: number | null;
  searchString: string;
}

function useMarketBoundaryTime(markets: SerializableMarket[]): number {
  const [nowUnix, setNowUnix] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scheduleNextBoundary = () => {
      if (timer) clearTimeout(timer);
      const now = Math.floor(Date.now() / 1000);
      setNowUnix((previous) => previous === now ? previous : now);

      let nextBoundary = Number.POSITIVE_INFINITY;
      for (const market of markets) {
        if (market.resolved || market.status === 'RESOLVED') continue;
        const closingSoonAt = market.resolutionTime - 3600;
        if (closingSoonAt > now && closingSoonAt < nextBoundary) nextBoundary = closingSoonAt;
        if (market.resolutionTime > now && market.resolutionTime < nextBoundary) {
          nextBoundary = market.resolutionTime;
        }
      }

      if (Number.isFinite(nextBoundary)) {
        const delayMs = Math.min((nextBoundary - now) * 1000 + 50, 2_147_000_000);
        timer = setTimeout(scheduleNextBoundary, Math.max(delayMs, 50));
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (timer) clearTimeout(timer);
        timer = undefined;
      } else {
        scheduleNextBoundary();
      }
    };

    scheduleNextBoundary();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [markets]);

  return nowUnix;
}

export default function MarketsClient({ markets, signalCoverage, liveMarkets, liveMarketStatuses }: MarketsClientProps) {
  const router = useRouter();
  const [selectedCategory, setSelectedCategory] = useState('All Markets');
  const [selectedTimeframe, setSelectedTimeframe] = useState<string | null>(null);
  const [selectedView, setSelectedView] = useState<MarketView>('live');
  const [sortBy, setSortBy] = useState<MarketSort>('closingSoon');
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebounce(searchQuery, 150);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [stakeModal, setStakeModal] = useState<{
    market: Market;
    side: StakeSide;
  } | null>(null);
  const [v2Trade, setV2Trade] = useState<{ marketAddress: `0x${string}`; question: string; buyYes: boolean } | null>(null);
  const [externalPositionModal, setExternalPositionModal] = useState<{
    market: ArcSignalLiveMarket;
    side: 'FOLLOW' | 'FADE';
  } | null>(null);

  const nowUnix = useMarketBoundaryTime(markets);

  const handleRefresh = useCallback(() => {
    setIsRefreshing(true);
    window.location.reload();
  }, []);

  const handleResetFilters = useCallback(() => {
    setSelectedCategory('All Markets');
    setSelectedTimeframe(null);
    setSelectedView('live');
    setSortBy('closingSoon');
    setSearchQuery('');
  }, []);

  const handleOpenPosition = useCallback((market: SerializableMarket, side: StakeSide) => {
    if (market.protocolVersion === 2) {
      // Trade V2 inline from a Probex account; without one (or without an address) the market page is the way in.
      const raw = market.proof?.marketAddress ?? market.contractAddress;
      if (ACCOUNTS_ENABLED && raw && /^0x[a-fA-F0-9]{40}$/.test(raw)) {
        setV2Trade({
          marketAddress: raw as `0x${string}`,
          question: market.question || market.marketId,
          buyYes: (side === 0) === aiPicksYes(followSideOf(market.analysis)),
        });
        return;
      }
      router.push(`/market/${market.marketId}`);
      return;
    }
    setStakeModal({ market: toUiMarket(market), side });
  }, [router]);

  // Pre-calculate numeric liquidity and share metrics once to avoid BigInt churn in loops
  const enrichedMarkets: EnrichedMarket[] = useMemo(() => {
    return markets.map((m) => {
      let follow = 0;
      let fade = 0;
      try {
        follow = Number(BigInt(m.followPool || '0')) / 1e6;
        fade = Number(BigInt(m.fadePool || '0')) / 1e6;
      } catch {
        follow = 0;
        fade = 0;
      }
      const total = follow + fade;

      return {
        ...m,
        totalLiquidityNum: total,
        yesShare: marketYesShare({ ...m, totalLiquidityNum: total }),
        searchString: `${m.question || ''} ${m.marketId} ${m.category}`.toLowerCase(),
      };
    });
  }, [markets]);

  // Counts for tabs & drawers
  const counts = useMemo(() => {
    let live = 0;
    let closingSoon = 0;
    let resolved = 0;

    for (let i = 0; i < enrichedMarkets.length; i++) {
      const m = enrichedMarkets[i];
      const isRes = m.resolved || m.status === 'RESOLVED';
      if (isRes) {
        resolved++;
      } else if (m.status !== 'CLOSED' && m.resolutionTime > nowUnix) {
        live++;
        if (m.resolutionTime - nowUnix <= 3600) {
          closingSoon++;
        }
      }
    }

    return {
      live,
      closingSoon,
      resolved,
      all: enrichedMarkets.length,
    };
  }, [enrichedMarkets, nowUnix]);

  // Primary filtering logic
  const filteredMarkets = useMemo(() => {
    const q = debouncedSearchQuery.trim().toLowerCase();

    return enrichedMarkets.filter((m) => {
      const isResolved = m.resolved || m.status === 'RESOLVED';
      const isPending = !isResolved && (m.status === 'PENDING_RESOLUTION' || m.resolutionTime <= nowUnix);
      const isOpen = !isResolved && !isPending && m.status !== 'CLOSED';
      const isClosingSoon = isOpen && m.resolutionTime - nowUnix <= 3600;

      // 1. View / Status Filter
      if (selectedView === 'live' && !isOpen) return false;
      if (selectedView === 'closingSoon' && !isClosingSoon) return false;
      if (selectedView === 'resolved' && !isResolved) return false;

      // 2. Category Filter
      if (selectedCategory !== 'All Markets' && m.category !== CATEGORY_LABEL_TO_CANONICAL[selectedCategory]) return false;

      // 3. Timeframe Filter
      if (selectedTimeframe && !m.marketId.includes(`-PRICE-${selectedTimeframe}-`)) return false;

      // 4. Fast Debounced Search Filter
      if (q && !m.searchString.includes(q)) return false;

      return true;
    });
  }, [enrichedMarkets, selectedView, selectedCategory, selectedTimeframe, debouncedSearchQuery, nowUnix]);

  // Fast O(1) float sorting
  const sortedMarkets = useMemo(() => {
    return [...filteredMarkets].sort(compareMarkets(sortBy));
  }, [filteredMarkets, sortBy]);

  const selectedLiveCategory = CATEGORY_LABEL_TO_LIVE[selectedCategory] ?? null;
  const isExternalFocusedCategory =
    selectedLiveCategory === 'politics' ||
    selectedLiveCategory === 'technology' ||
    selectedLiveCategory === 'economics';
  const liveSourceUnavailable = liveMarketStatuses.length > 0 && liveMarketStatuses.every((status) => !status.ok);
  const filteredLiveMarkets = useMemo(() => {
    if (selectedView === 'resolved' || selectedView === 'closingSoon' || !selectedLiveCategory) return [];
    const q = debouncedSearchQuery.trim().toLowerCase();
    return liveMarkets.filter((market) => {
      if (selectedLiveCategory !== 'all' && market.category !== selectedLiveCategory) return false;
      if (!q) return true;
      return `${market.question} ${market.title} ${market.category} ${market.source}`.toLowerCase().includes(q);
    }).sort((a, b) => {
      if (Boolean(a.arcSettlement) !== Boolean(b.arcSettlement)) return a.arcSettlement ? -1 : 1;
      return externalMarketScore(b) - externalMarketScore(a);
    });
  }, [debouncedSearchQuery, liveMarkets, selectedLiveCategory, selectedView]);

  // Featured / Trending markets (Top 2 high conviction or active markets)
  const trendingMarkets = useMemo(() => {
    let first: EnrichedMarket | undefined;
    let second: EnrichedMarket | undefined;
    const ranksAbove = (left: EnrichedMarket, right: EnrichedMarket) => {
      const liquidityDiff = left.totalLiquidityNum - right.totalLiquidityNum;
      return liquidityDiff !== 0
        ? liquidityDiff > 0
        : (confidenceScore(left) ?? -1) > (confidenceScore(right) ?? -1);
    };

    for (const market of enrichedMarkets) {
      if (market.resolved || market.resolutionTime <= nowUnix) continue;
      if (!first || ranksAbove(market, first)) {
        second = first;
        first = market;
      } else if (!second || ranksAbove(market, second)) {
        second = market;
      }
    }
    return first ? (second ? [first, second] : [first]) : [];
  }, [enrichedMarkets, nowUnix]);

  // Contextual empty state message
  const emptyStateContent = useMemo(() => {
    if (debouncedSearchQuery.trim() || selectedTimeframe || selectedCategory !== 'All Markets') {
      return {
        title: 'No markets found',
        message: 'No markets match your active filters or search query — try changing your filters.',
      };
    }
    if (selectedView === 'closingSoon') {
      return {
        title: 'No markets closing soon',
        message: 'No prediction markets are expiring in the next hour — check all active markets.',
      };
    }
    if (selectedView === 'live') {
      return {
        title: 'No active markets',
        message: 'No open prediction markets right now — new markets will appear here soon.',
      };
    }
    if (selectedView === 'resolved') {
      return {
        title: 'No resolved markets yet',
        message: 'Settled prediction markets and outcome claims will be archived here.',
      };
    }
    return {
      title: 'No open markets right now',
      message: 'New Probex markets are added regularly. Check back soon, or see the external market intelligence below.',
    };
  }, [debouncedSearchQuery, selectedTimeframe, selectedCategory, selectedView]);


  return (
    <>
      <PageContainer className="pt-8 pb-24 md:pb-12">
        <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0 space-y-6">
            <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
              <div>
                <h1 className="text-[28px] font-semibold tracking-[-0.02em] text-ink sm:text-[32px]">Markets</h1>
                <p className="mt-1 max-w-reading text-sm text-ink-2">
                  Arc-native markets with AI forecasts, plus read-only prices from external venues.
                </p>
              </div>
              <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-2">
                <span><strong className="font-mono font-medium text-ink num">{counts.live}</strong> open</span>
                <span><strong className="font-mono font-medium text-ink num">{counts.closingSoon}</strong> closing soon</span>
                <span><strong className="font-mono font-medium text-ink num">{counts.resolved}</strong> settled</span>
              </p>
            </header>

            {trendingMarkets.length > 0 && selectedView !== 'resolved' && !searchQuery && (
              <section aria-labelledby="trending-title" className="space-y-2">
                <h2 id="trending-title" className="text-sm font-medium text-ink-2">Trending</h2>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {trendingMarkets.map((m) => {
                    const ai = aiSummary(toUiMarket(m));
                    return (
                      <Link
                        key={m.marketId}
                        href={`/market/${m.marketId}`}
                        className="group flex items-center justify-between gap-3 rounded-xl border border-rule bg-panel p-4 transition-colors hover:border-rule-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="mb-1 flex items-center gap-2 text-xs text-ink-3">
                            <span className="capitalize">{m.category.toLowerCase()}</span>
                            <span className="font-mono num">{m.totalLiquidityNum.toFixed(2)} {usdcUnit(activeArcNetworkId === 'testnet')}</span>
                          </p>
                          <h3 className="line-clamp-2 break-words text-sm font-medium leading-snug text-ink">{m.question || m.marketId}</h3>
                        </div>
                        <div className="shrink-0 text-right text-xs">
                          <p className="font-mono text-ink-2 num">
                            {m.yesShare !== null ? `YES side ${Math.round(m.yesShare * 100)}%` : m.protocolVersion === 2 ? 'YES/NO shares' : 'No stakes yet'}
                          </p>
                          <p className="mt-0.5 text-ai">
                            {ai.pick ? <>AI: {ai.pick}{ai.forecast && <span className="num"> · {ai.forecast}</span>}</> : <span className="text-ink-3">No Probex forecast</span>}
                          </p>
                        </div>
                        <ArrowRight aria-hidden size={14} className="shrink-0 text-ink-3 transition-transform group-hover:translate-x-0.5 group-hover:text-ink" />
                      </Link>
                    );
                  })}
                </div>
              </section>
            )}

            <div className="space-y-3">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex items-center gap-1 overflow-x-auto rounded-lg border border-rule bg-sunken p-1">
                  {(
                    [
                      ['live', 'Open'],
                      ['closingSoon', 'Closing soon'],
                      ['resolved', 'Resolved'],
                      ['all', 'All'],
                    ] as const
                  ).map(([view, label]) => (
                    <button
                      key={view}
                      type="button"
                      onClick={() => setSelectedView(view)}
                      aria-pressed={selectedView === view}
                      className={`whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta ${selectedView === view ? 'bg-panel text-ink shadow-card' : 'text-ink-2 hover:text-ink'}`}
                    >
                      {label} <span className="font-mono text-xs text-ink-3 num">{counts[view]}</span>
                    </button>
                  ))}
                </div>

                <div className="flex flex-1 items-center justify-end gap-2 lg:max-w-lg">
                  <div className="relative flex-1">
                    <label htmlFor="markets-filter" className="sr-only">Filter markets</label>
                    <Search aria-hidden size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
                    <input
                      id="markets-filter"
                      type="search"
                      placeholder="Filter by question or asset"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="h-10 w-full rounded-lg border border-rule-strong bg-sunken pl-9 pr-3 text-sm text-ink placeholder:text-ink-3 focus:border-cta focus:outline-none focus:ring-2 focus:ring-cta/30"
                    />
                  </div>
                  <Select
                    label="Sort markets"
                    hideLabel
                    value={sortBy}
                    onChange={setSortBy}
                    options={(Object.keys(MARKET_SORT_LABELS) as MarketSort[]).map((key) => ({ value: key, label: MARKET_SORT_LABELS[key] }))}
                    className="hidden w-48 sm:block"
                  />
                  <button
                    type="button"
                    onClick={handleRefresh}
                    disabled={isRefreshing}
                    aria-label="Refresh markets"
                    title="Refresh markets"
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-rule text-ink-2 transition-colors hover:bg-sunken hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
                  >
                    <RotateCw aria-hidden className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsDrawerOpen(true)}
                    aria-label="Filters and sort"
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-rule text-ink-2 hover:bg-sunken hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta sm:hidden"
                  >
                    <SlidersHorizontal aria-hidden size={16} />
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5" role="group" aria-label="Category">
                  {CATEGORIES.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => {
                        setSelectedCategory(cat);
                        if (cat !== 'Crypto' && cat !== 'All Markets') setSelectedTimeframe(null);
                      }}
                      aria-pressed={selectedCategory === cat}
                      className={`whitespace-nowrap rounded-full border px-3 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta ${selectedCategory === cat ? 'border-ink bg-ink text-page' : 'border-rule text-ink-2 hover:border-rule-strong hover:text-ink'}`}
                    >
                      {cat === 'All Markets' ? 'All' : cat}
                    </button>
                  ))}
                </div>
                {(selectedCategory === 'Crypto' || selectedCategory === 'All Markets') && (
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Timeframe">
                    <span className="mr-1 text-xs text-ink-3">Timeframe</span>
                    <button
                      type="button"
                      onClick={() => setSelectedTimeframe(null)}
                      aria-pressed={selectedTimeframe === null}
                      className={`whitespace-nowrap rounded-full border px-3 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta ${selectedTimeframe === null ? 'border-ink bg-ink text-page' : 'border-rule text-ink-2 hover:border-rule-strong hover:text-ink'}`}
                    >
                      Any
                    </button>
                    {TIMEFRAMES.map((tf) => (
                      <button
                        key={tf}
                        type="button"
                        onClick={() => setSelectedTimeframe(selectedTimeframe === tf ? null : tf)}
                        aria-pressed={selectedTimeframe === tf}
                        className={`whitespace-nowrap rounded-full border px-3 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta ${selectedTimeframe === tf ? 'border-ink bg-ink text-page' : 'border-rule text-ink-2 hover:border-rule-strong hover:text-ink'}`}
                      >
                        {tf}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <section aria-label="Probex markets" className="space-y-2">
              <p className="text-xs text-ink-3">
                Showing <span className="font-mono text-ink-2 num">{sortedMarkets.length}</span> market{sortedMarkets.length !== 1 ? 's' : ''}
              </p>
              {sortedMarkets.length > 0 ? (
                <div className="overflow-hidden rounded-xl border border-rule bg-panel pt-3 [&>article:last-child]:border-b-0">
                  <MarketRowHeader />
                  {sortedMarkets.map((market) => (
                    <MarketRow
                      key={market.marketId}
                      market={market}
                      signalCoverage={signalCoverage[market.marketId]}
                      onFollow={() => handleOpenPosition(market, 0)}
                      onFade={() => handleOpenPosition(market, 1)}
                    />
                  ))}
                </div>
              ) : isExternalFocusedCategory ? (
                <p className="rounded-xl border border-rule bg-panel p-6 text-sm text-ink-2">
                  No Arc-native markets are deployed in this category yet. External market prices are shown below.
                </p>
              ) : (
                <EmptyState
                  icon={<Search size={20} />}
                  title={emptyStateContent.title}
                  body={emptyStateContent.message}
                  action={(debouncedSearchQuery.trim() || selectedTimeframe || selectedCategory !== 'All Markets' || selectedView !== 'live')
                    ? <Button variant="secondary" size="sm" onClick={handleResetFilters}>Clear filters</Button>
                    : undefined}
                />
              )}
            </section>

            {(selectedLiveCategory === 'all' || selectedLiveCategory === 'politics' || selectedLiveCategory === 'technology' || selectedLiveCategory === 'economics') && selectedView !== 'resolved' && selectedView !== 'closingSoon' && (
              <section aria-labelledby="external-title" className="space-y-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                  <div>
                    <h2 id="external-title" className="text-lg font-semibold tracking-[-0.01em] text-ink">External markets</h2>
                    <p className="mt-0.5 max-w-reading text-sm text-ink-2">
                      Prices from other prediction venues, read only. They do not settle on Arc.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {liveMarketStatuses.map((status) => (
                      <Chip key={status.source} tone={status.ok ? 'neutral' : 'warning'} className="capitalize">
                        {status.source} · {status.ok ? status.count : 'unavailable'}
                      </Chip>
                    ))}
                  </div>
                </div>

                {liveSourceUnavailable ? (
                  <p role="status" className="rounded-xl border border-warning/40 bg-warning/10 p-4 text-sm text-ink">
                    External market prices are unavailable right now. Probex markets above are not affected.
                  </p>
                ) : filteredLiveMarkets.length > 0 ? (
                  <div className="space-y-2.5">
                    {filteredLiveMarkets.map((market) => (
                      <ExternalLiveMarketCard
                        key={market.id}
                        market={market}
                        onTrade={(side) => setExternalPositionModal({ market, side })}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="rounded-xl border border-rule bg-panel p-6 text-sm text-ink-2">No external markets in this category right now.</p>
                )}
              </section>
            )}
          </div>

          <aside className="hidden xl:block" aria-label="Live activity">
            <div className="sticky top-20">
              <LiveActivity limit={8} />
            </div>
          </aside>
        </div>
      </PageContainer>

      {/* Responsive Mobile Filters Drawer */}
      <MarketFiltersDrawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        selectedCategory={selectedCategory}
        onSelectCategory={setSelectedCategory}
        selectedView={selectedView}
        onSelectView={setSelectedView}
        selectedTimeframe={selectedTimeframe}
        onSelectTimeframe={setSelectedTimeframe}
        sortBy={sortBy}
        onSelectSort={setSortBy}
        onReset={handleResetFilters}
        counts={counts}
      />

      {v2Trade && (
        <AccountTradeModal
          marketAddress={v2Trade.marketAddress}
          question={v2Trade.question}
          initialBuyYes={v2Trade.buyYes}
          onClose={() => setV2Trade(null)}
        />
      )}
      {externalPositionModal && ACCOUNTS_ENABLED && externalPositionModal.market.arcSettlement?.marketAddress && (
        <AccountTradeModal
          marketAddress={externalPositionModal.market.arcSettlement.marketAddress as `0x${string}`}
          question={externalPositionModal.market.title}
          initialBuyYes={sideBuysYes(externalPositionModal.side, externalPositionModal.market.aiSuggestedSide)}
          onClose={() => setExternalPositionModal(null)}
        />
      )}
      {externalPositionModal && !ACCOUNTS_ENABLED && (
        <ExternalV2PositionModal
          market={externalPositionModal.market}
          initialSide={externalPositionModal.side}
          onClose={() => setExternalPositionModal(null)}
        />
      )}

      {/* Stake Modal */}
      {stakeModal && (
        <StakeModal
          market={stakeModal.market}
          side={stakeModal.side}
          isOpen={true}
          onClose={() => setStakeModal(null)}
        />
      )}
    </>
  );
}
