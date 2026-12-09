'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { cx } from '@/components/ui/cx';
import { formatUsdc } from '@/components/ui/format';
import { activeArcNetworkId } from '@/lib/arc-network';

interface ActivityItem {
  id: string;
  marketId: string;
  walletAddress: string;
  side: number;
  amountUsdc: number;
  question: string;
  category: string;
}

const REFRESH_MS = 20_000;

/** Recent trades across all markets, from /api/activity. Pauses while the tab is hidden. */
export default function LiveActivity({ limit = 6, className }: { limit?: number; className?: string }) {
  const [items, setItems] = useState<ActivityItem[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch('/api/activity');
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { activities?: ActivityItem[] };
        if (!cancelled) setItems((data.activities ?? []).slice(0, limit));
      } catch {
        if (!cancelled) setItems(current => current ?? []);
      }
    };
    void load();
    const timer = setInterval(load, REFRESH_MS);
    const onVisible = () => { if (!document.hidden) void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [limit]);

  return (
    <section aria-labelledby="live-activity" className={cx('rounded-xl border border-rule bg-panel p-4', className)}>
      <h2 id="live-activity" className="text-sm font-semibold text-ink">Recent trades</h2>
      {items === null ? (
        <p className="mt-3 text-sm text-ink-3">Loading…</p>
      ) : items.length === 0 ? (
        <p className="mt-3 text-sm text-ink-3">No trades yet.</p>
      ) : (
        <ul className="mt-2 divide-y divide-rule">
          {items.map(item => {
            // side 0 follows the AI forecast, 1 fades it. Which token that is depends on the market, so no YES/NO here.
            const follow = item.side === 0;
            return (
              <li key={item.id} className="py-2.5">
                <Link href={`/market/${item.marketId}`} className="line-clamp-2 text-sm leading-snug text-ink hover:underline">
                  {item.question}
                </Link>
                <p className="mt-1 flex items-center gap-2 text-xs text-ink-3">
                  <span className="font-medium text-ink-2">{follow ? 'Followed AI' : 'Faded AI'}</span>
                  <span className="font-mono num text-ink-2">{formatUsdc(item.amountUsdc, { test: activeArcNetworkId === 'testnet', compact: true })}</span>
                  <span className="font-mono">{item.walletAddress.slice(0, 6)}…{item.walletAddress.slice(-4)}</span>
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
