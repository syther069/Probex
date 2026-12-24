'use client';

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Search } from '@/components/ui/icons';
import Dialog from '@/components/ui/Dialog';
import { cx } from '@/components/ui/cx';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { networkPath } from '@/lib/network-selection';

export interface SearchableMarket {
  marketId: string;
  question?: string;
  category?: string;
}

/** Dispatch on window to open search from anywhere (the mobile bottom bar uses it). */
export const OPEN_SEARCH_EVENT = 'probex:open-search';

const RESULT_LIMIT = 8;

/** Every word of the query must appear in the question or category. Markets without a question are skipped. */
export function filterMarkets<T extends SearchableMarket>(markets: T[], query: string, limit = RESULT_LIMIT): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const out: T[] = [];
  for (const market of markets) {
    if (!market.question) continue;
    const text = `${market.question} ${market.category ?? ''}`.toLowerCase();
    if (words.every(word => text.includes(word))) out.push(market);
    if (out.length >= limit) break;
  }
  return out;
}

function isTyping(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
}

/** Search the public market list. Opens with "/" or the top bar button; uses the existing /api/markets list. */
export default function MarketSearch({ className }: { className?: string }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const { id: network } = useTradeNetwork();
  const [loaded, setLoaded] = useState<{ network: string; markets: SearchableMarket[] } | null>(null);
  const markets = loaded?.network === network ? loaded.markets : null;
  const [failed, setFailed] = useState(false);
  const loading = useRef(false);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === '/' && !event.metaKey && !event.ctrlKey && !isTyping(event.target)) {
        event.preventDefault();
        setOpen(true);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener(OPEN_SEARCH_EVENT, onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(OPEN_SEARCH_EVENT, onOpen);
    };
  }, []);

  useEffect(() => {
    if (!open || markets || loading.current) return;
    loading.current = true;
    fetch(networkPath('/api/markets?limit=300', network))
      .then(res => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((data: { markets?: SearchableMarket[] }) => { setLoaded({ network, markets: data.markets ?? [] }); setFailed(false); })
      .catch(() => setFailed(true))
      .finally(() => { loading.current = false; });
  }, [open, markets, network]);

  const results = useMemo(() => filterMarkets(markets ?? [], query), [markets, query]);

  const close = () => { setOpen(false); setQuery(''); setActive(0); };
  const go = (market: SearchableMarket) => { close(); router.push(`/market/${market.marketId}`); };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(i => Math.min(results.length - 1, i + 1)); }
    if (event.key === 'ArrowUp') { event.preventDefault(); setActive(i => Math.max(0, i - 1)); }
    if (event.key === 'Enter' && results[active]) { event.preventDefault(); go(results[active]); }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cx(
          'inline-flex h-10 items-center gap-2.5 rounded-full border border-rule bg-sunken/70 pl-4 pr-2 text-sm text-ink-3 transition-[border-color,color,background-color] duration-200 hover:border-rule-strong hover:bg-sunken hover:text-ink-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta',
          className,
        )}
      >
        <Search aria-hidden className="h-4 w-4" />
        <span className="flex-1 text-left">Search markets</span>
        <kbd className="inline-flex h-6 min-w-6 items-center justify-center rounded-full border border-rule bg-panel px-1.5 font-mono text-[11px] text-ink-3">/</kbd>
      </button>
      <Dialog open={open} onClose={close} title="Search markets" className="sm:max-w-xl">
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
          <input
            autoFocus
            type="search"
            role="combobox"
            aria-label="Search markets"
            aria-expanded={results.length > 0}
            aria-controls={`${id}-results`}
            aria-activedescendant={results[active] ? `${id}-r-${active}` : undefined}
            value={query}
            onChange={event => { setQuery(event.target.value); setActive(0); }}
            onKeyDown={onKeyDown}
            placeholder="Bitcoin, rates, elections…"
            className="h-11 w-full rounded-lg border border-rule-strong bg-sunken pl-9 pr-3 text-[15px] text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-cta"
          />
        </div>
        <ul id={`${id}-results`} role="listbox" aria-label="Markets" className="mt-3 max-h-[50dvh] overflow-y-auto">
          {results.map((market, index) => (
            <li
              key={market.marketId}
              id={`${id}-r-${index}`}
              role="option"
              aria-selected={index === active}
              onMouseEnter={() => setActive(index)}
              onClick={() => go(market)}
              className={cx('cursor-pointer rounded-md px-3 py-2.5', index === active && 'bg-sunken')}
            >
              <p className="text-sm leading-snug text-ink">{market.question}</p>
              {market.category && <p className="mt-0.5 text-xs capitalize text-ink-3">{market.category}</p>}
            </li>
          ))}
        </ul>
        <p role="status" className="px-3 py-2 text-sm text-ink-3">
          {failed ? 'Markets could not be loaded. Try again in a moment.'
            : markets === null ? 'Loading markets…'
            : results.length === 0 ? (query ? 'No markets match.' : 'No open markets.')
            : ''}
        </p>
      </Dialog>
    </>
  );
}
