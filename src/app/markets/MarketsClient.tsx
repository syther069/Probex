'use client';

import React, { useEffect, useMemo, useState, useCallback } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useReadContracts } from 'wagmi';
import { RotateCw, Search, SlidersHorizontal, ArrowRight } from 'lucide-react';
import PageContainer from '@/components/layout/PageContainer';
import { MarketRow, MarketRowHeader } from '@/components/markets/MarketRow';
import LiveActivity from '@/components/markets/LiveActivity';
import Select from '@/components/ui/Select';
import Button from '@/components/ui/Button';
import EmptyState from '@/components/ui/EmptyState';
import { cx } from '@/components/ui/cx';
import type { MarketView, MarketSort } from '@/components/markets/MarketFiltersDrawer';
import { compareMarkets, marketYesShare, MARKET_SORT_LABELS, type SortableMarket } from '@/lib/market-sort';
import { followSideOf } from '@/lib/market-display';
import { aiPicksYes, v2PoolUnfunded, v2YesProbability } from '@/lib/market-insight';
import { trackRecordText } from '@/lib/market-scale';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { Market, StakeSide } from '@/types';
import type { SerializableMarket } from '@/lib/markets';
import type { SignalCoverageRecord } from '@/lib/signal-intelligence/types';
import { toUiMarket } from '@/lib/ui-market';
import { useDebounce } from '@/hooks/useDebounce';
import { PREDICTION_MARKET_AMM_V2_ABI } from '@/lib/contracts-v2';
import { availableCategories, marketTopic, probexMarketCategory, type MarketCategoryKey } from '@/lib/market-categories';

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

interface MarketsClientProps {
  markets: SerializableMarket[];
  signalCoverage: Record<string, SignalCoverageRecord>;
  /** Settled-market AI record from getPlatformStats; null when unavailable. */
  aiRecord?: { accuracyPercent: number | null; sampleSize: number } | null;
  /** Unix seconds when the server rendered the list; the countdowns start from it. */
  renderedAt: number;
}

/** Where a market comes from. X Intents is the core feature and the default. */
type MarketSource = 'x-intents' | 'probex';
const SOURCE_LABELS: Record<MarketSource, string> = { 'x-intents': 'X Intents', probex: 'Probex' };

const TIMEFRAMES = ['5m', '15m', '1h', '4h', '24h'];
const timeframeOf = (marketId: string) => marketId.match(/-PRICE-(5m|15m|1h|4h|24h)-/)?.[1] ?? null;

const VIEW_LABELS: Record<MarketView, string> = { live: 'Open', closingSoon: 'Closing soon', resolved: 'Resolved', all: 'All' };

interface EnrichedMarket extends SerializableMarket {
  totalLiquidityNum: number;
  /** V1 YES-side pool share (0–1); null for V2 or empty pools. */
  yesShare: number | null;
  searchString: string;
  source: MarketSource;
  topic: MarketCategoryKey;
}

/** Time for the list: refreshed every minute, and right when a market starts closing soon or closes. */
function useMarketBoundaryTime(markets: SerializableMarket[], renderedAt: number): number {
  const [nowUnix, setNowUnix] = useState(renderedAt);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scheduleNextBoundary = () => {
      if (timer) clearTimeout(timer);
      const now = Math.floor(Date.now() / 1000);
      setNowUnix((previous) => previous === now ? previous : now);

      let nextBoundary = now + 60;
      for (const market of markets) {
        if (market.resolved || market.status === 'RESOLVED') continue;
        const closingSoonAt = market.resolutionTime - 3600;
        if (closingSoonAt > now && closingSoonAt < nextBoundary) nextBoundary = closingSoonAt;
        if (market.resolutionTime > now && market.resolutionTime < nextBoundary) {
          nextBoundary = market.resolutionTime;
        }
      }

      timer = setTimeout(scheduleNextBoundary, (nextBoundary - now) * 1000 + 50);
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

function Legend() {
  const item = (swatch: string, label: string) => (
    <span className="inline-flex items-center gap-1.5 text-xs text-ink-2">
      <span aria-hidden className={cx('h-2.5 w-1 rounded-full', swatch)} />{label}
    </span>
  );
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {item('bg-ink', 'Market price')}
      {item('bg-ai', 'AI forecast')}
      {item('bg-info', 'X lean')}
    </p>
  );
}

function RailCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-rule bg-panel p-4">
      <h2 className="text-sm font-medium text-ink">{title}</h2>
      <div className="mt-1.5">{children}</div>
    </section>
  );
}

export default function MarketsClient({ markets, signalCoverage, aiRecord = null, renderedAt }: MarketsClientProps) {
  const router = useRouter();
  const trade = useTradeNetwork();
  const [selectedSource, setSelectedSource] = useState<MarketSource>('x-intents');
  const [selectedCategory, setSelectedCategory] = useState<MarketCategoryKey>('all');
  const [selectedTimeframe, setSelectedTimeframe] = useState<string | null>(null);
  const [selectedView, setSelectedView] = useState<MarketView>('live');
  const [sortBy, setSortBy] = useState<MarketSort>('disagreement');
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebounce(searchQuery, 150);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [stakeModal, setStakeModal] = useState<{ market: Market; side: StakeSide } | null>(null);
  const [v2Trade, setV2Trade] = useState<{ marketAddress: `0x${string}`; question: string; buyYes: boolean } | null>(null);


  const nowUnix = useMarketBoundaryTime(markets, renderedAt);

  const selectSource = useCallback((source: MarketSource) => {
    setSelectedSource(source);
    setSelectedCategory('all');
    setSelectedTimeframe(null);
    setOpenRow(null);
  }, []);
  const selectCategory = useCallback((key: MarketCategoryKey) => {
    setSelectedCategory(key);
    if (key !== 'crypto' && key !== 'all') setSelectedTimeframe(null);
  }, []);

  const handleRefresh = useCallback(() => {
    setIsRefreshing(true);
    window.location.reload();
  }, []);

  const handleResetFilters = useCallback(() => {
    setSelectedCategory('all');
    setSelectedTimeframe(null);
    setSelectedView('live');
    setSortBy('disagreement');
    setSearchQuery('');
  }, []);

  const handleOpenPosition = useCallback((market: SerializableMarket, side: StakeSide) => {
    if (market.protocolVersion === 2) {
      // Trade V2 inline from a Probex account; without one (or without an address) the market page is the way in.
      const raw = market.proof?.marketAddress ?? market.contractAddress;
      if (trade.accounts && raw && /^0x[a-fA-F0-9]{40}$/.test(raw)) {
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
  }, [router, trade.accounts]);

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
        source: probexMarketCategory(m) === 'x-intents' ? 'x-intents' : 'probex',
        topic: marketTopic(m.category),
      };
    });
  }, [markets]);

  const statusOf = useCallback((m: EnrichedMarket) => {
    const isResolved = m.resolved || m.status === 'RESOLVED';
    const isPending = !isResolved && (m.status === 'PENDING_RESOLUTION' || m.resolutionTime <= nowUnix);
    const isOpen = !isResolved && !isPending && m.status !== 'CLOSED';
    return { isResolved, isOpen, isClosingSoon: isOpen && m.resolutionTime - nowUnix <= 3600 };
  }, [nowUnix]);
  const inView = useCallback((m: EnrichedMarket, view: MarketView) => {
    const s = statusOf(m);
    if (view === 'live') return s.isOpen;
    if (view === 'closingSoon') return s.isClosingSoon;
    if (view === 'resolved') return s.isResolved;
    return true;
  }, [statusOf]);

  // Sources offered: only those with markets in the current status view. Shown as tabs once two have markets.
  const sourceCounts = useMemo(() => {
    const c: Record<MarketSource, number> = { 'x-intents': 0, probex: 0 };
    for (const m of enrichedMarkets) if (inView(m, selectedView)) c[m.source]++;
    return c;
  }, [enrichedMarkets, inView, selectedView]);
  const sources = (Object.keys(SOURCE_LABELS) as MarketSource[]).filter((s) => sourceCounts[s] > 0 || s === selectedSource);
  // Fall back to the first source with markets when the chosen one is empty (e.g. no X Intents open right now).
  const activeSource: MarketSource = sourceCounts[selectedSource] > 0 ? selectedSource : (sources.find((s) => sourceCounts[s] > 0) ?? selectedSource);

  // Status counts for the current source.
  const counts = useMemo(() => {
    const c = { live: 0, closingSoon: 0, resolved: 0, all: 0 };
    for (const m of enrichedMarkets) {
      if (m.source !== activeSource) continue;
      c.all++;
      const s = statusOf(m);
      if (s.isResolved) c.resolved++;
      else if (s.isOpen) { c.live++; if (s.isClosingSoon) c.closingSoon++; }
    }
    return c;
  }, [enrichedMarkets, activeSource, statusOf]);

  // Topics offered: only those with markets in the current source.
  const categories = useMemo(() => availableCategories(
    enrichedMarkets.filter((m) => m.source === activeSource).map((m) => m.topic),
    selectedCategory,
  ), [activeSource, enrichedMarkets, selectedCategory]);
  // Timeframes offered only when a loaded price market in this source has them.
  const timeframes = useMemo(() => {
    const present = new Set(enrichedMarkets.filter((m) => m.source === activeSource).map((m) => timeframeOf(m.marketId)));
    return TIMEFRAMES.filter((tf) => present.has(tf));
  }, [enrichedMarkets, activeSource]);
  const showTimeframes = timeframes.length > 0 && (selectedCategory === 'all' || selectedCategory === 'crypto');

  const filteredMarkets = useMemo(() => {
    const q = debouncedSearchQuery.trim().toLowerCase();
    return enrichedMarkets.filter((m) => {
      if (m.source !== activeSource) return false;
      if (!inView(m, selectedView)) return false;
      if (selectedCategory !== 'all' && m.topic !== selectedCategory) return false;
      if (selectedTimeframe && !m.marketId.includes(`-PRICE-${selectedTimeframe}-`)) return false;
      if (q && !m.searchString.includes(q)) return false;
      return true;
    });
  }, [activeSource, enrichedMarkets, inView, selectedView, selectedCategory, selectedTimeframe, debouncedSearchQuery]);

  // Live V2 prices for the open V2 rows, read from the AMM reserves in one batched call.
  const v2Amms = useMemo(() => filteredMarkets
    .filter((m) => m.protocolVersion === 2 && !m.resolved && /^0x[a-fA-F0-9]{40}$/.test(m.proof?.ammAddress ?? ''))
    .map((m) => ({ marketId: m.marketId, amm: m.proof!.ammAddress as `0x${string}` })), [filteredMarkets]);
  const { data: v2Reserves } = useReadContracts({
    contracts: v2Amms.map(({ amm }) => ({ address: amm, abi: PREDICTION_MARKET_AMM_V2_ABI, functionName: 'reserves', chainId: trade.chain.id }) as const),
    query: { enabled: v2Amms.length > 0, staleTime: 15_000, refetchInterval: 30_000 },
  });
  const { v2Prices, v2Unfunded } = useMemo(() => {
    const prices: Record<string, number | null> = {};
    const unfunded: Record<string, boolean> = {};
    v2Amms.forEach(({ marketId }, i) => {
      const result = v2Reserves?.[i];
      const r = result?.status === 'success' ? (result.result as readonly [bigint, bigint]) : null;
      unfunded[marketId] = r !== null && v2PoolUnfunded(r[0], r[1]);
      prices[marketId] = r && !unfunded[marketId] ? v2YesProbability(r[0], r[1]) : null;
    });
    return { v2Prices: prices, v2Unfunded: unfunded };
  }, [v2Amms, v2Reserves]);

  // Biggest AI gap uses the live V2 price; markets without one sort last, nearest close first.
  const sortedMarkets = useMemo(() => {
    const livePrice = (m: SortableMarket) => v2Prices[(m as EnrichedMarket).marketId] ?? null;
    return [...filteredMarkets].sort(compareMarkets(sortBy, livePrice));
  }, [filteredMarkets, sortBy, v2Prices]);

  const filtersActive = Boolean(debouncedSearchQuery.trim() || selectedTimeframe || selectedCategory !== 'all');
  const emptyStateContent = filtersActive
    ? { title: 'No markets found', message: 'No markets match your filters or search. Try changing them.' }
    : selectedView === 'closingSoon'
      ? { title: 'No markets closing soon', message: 'No markets close in the next hour.' }
      : selectedView === 'resolved'
        ? { title: 'No resolved markets yet', message: 'Settled markets and claims will be listed here.' }
        : { title: 'No open markets right now', message: 'New markets are added regularly. Check back soon.' };

  const record = aiRecord ? trackRecordText(aiRecord) : null;

  return (
    <>
      <PageContainer className="pt-8 pb-24 md:pb-12">
        <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_280px]">
          <div className="min-w-0 space-y-5">
            <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
              <div>
                <h1 className="text-[28px] font-semibold tracking-[-0.02em] text-ink sm:text-[32px]">Markets</h1>
                <p className="mt-1 max-w-reading text-sm text-ink-2">
                  Where the AI, X and the price disagree. {trade.testnet ? 'Trades use test USDC on Arc Testnet.' : 'Trades use real USDC on Arc mainnet.'}
                </p>
              </div>
              <Legend />
            </header>

            <div className="space-y-3">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                {sources.length > 1 ? (
                  <div className="flex items-center gap-1 overflow-x-auto rounded-lg border border-rule bg-sunken p-1" role="group" aria-label="Source">
                    {sources.map((source) => (
                      <button
                        key={source}
                        type="button"
                        onClick={() => selectSource(source)}
                        aria-pressed={activeSource === source}
                        className={cx(
                          'whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta',
                          activeSource === source ? 'bg-panel text-ink shadow-card' : 'text-ink-2 hover:text-ink',
                        )}
                      >
                        {SOURCE_LABELS[source]} <span className="font-mono text-xs text-ink-3 num">{sourceCounts[source]}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <h2 className="text-sm font-medium text-ink">{SOURCE_LABELS[activeSource]}</h2>
                )}

                <div className="flex flex-1 items-center justify-end gap-2 lg:max-w-xl">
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
                    label="Status"
                    hideLabel
                    value={selectedView}
                    onChange={(view) => { setSelectedView(view); setOpenRow(null); }}
                    options={(Object.keys(VIEW_LABELS) as MarketView[]).map((view) => ({ value: view, label: `${VIEW_LABELS[view]} (${counts[view]})` }))}
                    className="hidden w-40 sm:block"
                  />
                  <Select
                    label="Sort markets"
                    hideLabel
                    value={sortBy}
                    onChange={setSortBy}
                    options={(Object.keys(MARKET_SORT_LABELS) as MarketSort[]).map((key) => ({ value: key, label: MARKET_SORT_LABELS[key] }))}
                    className="hidden w-44 sm:block"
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

              {(categories.length > 2 || showTimeframes) && (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  {categories.length > 2 && (
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5" role="group" aria-label="Topic">
                      {categories.map(({ key, label }) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => selectCategory(key)}
                          aria-pressed={selectedCategory === key}
                          className={cx(
                            'whitespace-nowrap rounded-full border px-3 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta',
                            selectedCategory === key ? 'border-cta bg-cta text-on-cta' : 'border-rule text-ink-2 hover:border-rule-strong hover:text-ink',
                          )}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                  {showTimeframes && (
                    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Timeframe">
                      <span className="mr-1 text-xs text-ink-3">Timeframe</span>
                      {[null, ...timeframes].map((tf) => (
                        <button
                          key={tf ?? 'any'}
                          type="button"
                          onClick={() => setSelectedTimeframe(tf === selectedTimeframe ? null : tf)}
                          aria-pressed={selectedTimeframe === tf}
                          className={cx(
                            'whitespace-nowrap rounded-full border px-3 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta',
                            selectedTimeframe === tf ? 'border-cta bg-cta text-on-cta' : 'border-rule text-ink-2 hover:border-rule-strong hover:text-ink',
                          )}
                        >
                          {tf ?? 'Any'}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <section aria-label={`${SOURCE_LABELS[activeSource]} markets`} className="space-y-2">
                <p className="text-xs text-ink-3">
                  <span className="font-mono text-ink-2 num">{sortedMarkets.length}</span> market{sortedMarkets.length !== 1 ? 's' : ''}
                  {' · '}sorted by {MARKET_SORT_LABELS[sortBy].toLowerCase()}
                </p>
                {sortedMarkets.length > 0 ? (
                  <div className="overflow-hidden rounded-xl border border-rule bg-panel pt-3 [&>article:last-child]:border-b-0">
                    <MarketRowHeader />
                    {sortedMarkets.map((market) => (
                      <MarketRow
                        key={market.marketId}
                        market={market}
                        now={nowUnix}
                        signalCoverage={signalCoverage[market.marketId]}
                        v2YesPrice={v2Prices[market.marketId]}
                        unfunded={v2Unfunded[market.marketId]}
                        expanded={openRow === market.marketId}
                        onToggle={() => setOpenRow((id) => (id === market.marketId ? null : market.marketId))}
                        onFollow={() => handleOpenPosition(market, 0)}
                        onFade={() => handleOpenPosition(market, 1)}
                      />
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    icon={<Search size={20} />}
                    title={emptyStateContent.title}
                    body={emptyStateContent.message}
                    action={(filtersActive || selectedView !== 'live')
                      ? <Button variant="secondary" size="sm" onClick={handleResetFilters}>Clear filters</Button>
                      : undefined}
                  />
                )}
              </section>
          </div>

          <aside className="space-y-3 xl:sticky xl:top-20 xl:self-start" aria-label="Your positions, AI record and recent trades">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
              {record && (
                <RailCard title="AI track record">
                  <p className="text-2xl font-semibold text-ink">
                    <span className="font-mono num">{record.value}</span>{' '}
                    <span className="text-sm font-normal text-ink-2">{record.note}</span>
                  </p>
                </RailCard>
              )}
              <RailCard title="Your positions">
                <p className="text-sm text-ink-2">See what you hold and what you can claim.</p>
                <Link href="/portfolio" className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-ink underline-offset-2 hover:underline">
                  Open portfolio <ArrowRight aria-hidden size={14} />
                </Link>
              </RailCard>
            </div>
            {/* The activity feed reads the older contracts of the build network, so it is not shown for V3. */}
            {trade.version !== 'v3' && <div className="hidden xl:block">
              <LiveActivity limit={6} />
            </div>}
          </aside>
        </div>
      </PageContainer>

      {/* Responsive Mobile Filters Drawer */}
      <MarketFiltersDrawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        categories={categories}
        selectedCategory={selectedCategory}
        onSelectCategory={selectCategory}
        timeframes={showTimeframes ? timeframes : []}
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
