'use client';

import React from 'react';
import { Check } from 'lucide-react';
import Sheet from '@/components/ui/Sheet';
import Button from '@/components/ui/Button';
import { cx } from '@/components/ui/cx';
import { MARKET_SORT_LABELS, type MarketSortKey } from '@/lib/market-sort';
import type { MarketCategoryKey, MarketCategoryOption } from '@/lib/market-categories';

export type MarketView = 'live' | 'closingSoon' | 'resolved' | 'all';
export type MarketSort = MarketSortKey;

interface MarketFiltersDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  /** Only the categories that have markets (see availableCategories). */
  categories: MarketCategoryOption[];
  selectedCategory: MarketCategoryKey;
  onSelectCategory: (cat: MarketCategoryKey) => void;
  /** Only the timeframes a loaded market has; the group is hidden when empty. */
  timeframes: string[];
  selectedView: MarketView;
  onSelectView: (view: MarketView) => void;
  selectedTimeframe: string | null;
  onSelectTimeframe: (tf: string | null) => void;
  /** The sorts this network has. */
  sorts: readonly MarketSort[];
  sortBy: MarketSort;
  onSelectSort: (sort: MarketSort) => void;
  onReset: () => void;
  counts: {
    live: number;
    closingSoon: number;
    resolved: number;
    all: number;
  };
}


const SORT_HINTS: Record<MarketSort, string> = {
  closingSoon: 'Nearest close first',
  liquidity: 'Most USDC in the market',
  active: 'Most recent trading',
  newest: 'Recently opened',
  confidence: "The model's self-rating; markets without a Probex forecast last",
  disagreement: 'Largest gap between the AI forecast and the market',
  imbalance: 'Most uneven YES/NO pools (pool markets only)',
};

const option = (active: boolean) => cx(
  'flex min-h-11 items-center justify-between gap-2 rounded-lg border px-3 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta',
  active ? 'border-ink bg-sunken text-ink' : 'border-rule text-ink-2 hover:border-rule-strong hover:text-ink',
);

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-medium text-ink">{title}</legend>
      {children}
    </fieldset>
  );
}

/** Filters and sort for phones (the desktop list shows these inline). */
export function MarketFiltersDrawer({
  isOpen,
  onClose,
  categories,
  selectedCategory,
  onSelectCategory,
  timeframes,
  selectedView,
  onSelectView,
  selectedTimeframe,
  onSelectTimeframe,
  sorts,
  sortBy,
  onSelectSort,
  onReset,
  counts,
}: MarketFiltersDrawerProps) {
  return (
    <Sheet
      open={isOpen}
      onClose={onClose}
      title="Filters and sort"
      footer={
        <div className="flex gap-3">
          <Button variant="secondary" className="flex-1" onClick={onReset}>Reset</Button>
          <Button className="flex-1" onClick={onClose}>Show markets</Button>
        </div>
      }
    >
      <div className="space-y-6">
        <Group title="Status">
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['live', 'Open', counts.live],
                ['closingSoon', 'Closing soon', counts.closingSoon],
                ['resolved', 'Resolved', counts.resolved],
                ['all', 'All', counts.all],
              ] as const
            ).map(([view, label, count]) => (
              <button key={view} type="button" aria-pressed={selectedView === view} onClick={() => onSelectView(view)} className={option(selectedView === view)}>
                <span>{label}</span>
                <span className="font-mono text-xs text-ink-3 num">{count}</span>
              </button>
            ))}
          </div>
        </Group>

        {categories.length > 1 && (
        <Group title="Topic">
          <div className="grid grid-cols-2 gap-2">
            {categories.map(({ key, label }) => (
              <button key={key} type="button" aria-pressed={selectedCategory === key} onClick={() => onSelectCategory(key)} className={option(selectedCategory === key)}>
                {label}
              </button>
            ))}
          </div>
        </Group>
        )}

        {timeframes.length > 0 && (
        <Group title="Timeframe">
          <div className="flex flex-wrap gap-2">
            <button type="button" aria-pressed={selectedTimeframe === null} onClick={() => onSelectTimeframe(null)} className={option(selectedTimeframe === null)}>
              Any
            </button>
            {timeframes.map((tf) => (
              <button
                key={tf}
                type="button"
                aria-pressed={selectedTimeframe === tf}
                onClick={() => onSelectTimeframe(selectedTimeframe === tf ? null : tf)}
                className={option(selectedTimeframe === tf)}
              >
                {tf}
              </button>
            ))}
          </div>
        </Group>
        )}

        <Group title="Sort">
          <div className="space-y-2" role="radiogroup" aria-label="Sort markets">
            {sorts.map((key) => (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={sortBy === key}
                onClick={() => onSelectSort(key)}
                className={cx(option(sortBy === key), 'w-full py-2')}
              >
                <span>
                  <span className="block">{MARKET_SORT_LABELS[key]}</span>
                  <span className="block text-xs text-ink-3">{SORT_HINTS[key]}</span>
                </span>
                {sortBy === key && <Check aria-hidden size={16} className="shrink-0 text-ink" />}
              </button>
            ))}
          </div>
        </Group>
      </div>
    </Sheet>
  );
}
