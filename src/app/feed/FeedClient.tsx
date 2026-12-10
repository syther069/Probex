'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import PageContainer from '@/components/layout/PageContainer';
import Button from '@/components/ui/Button';
import Chip from '@/components/ui/Chip';
import EmptyState from '@/components/ui/EmptyState';
import Segmented from '@/components/ui/Segmented';
import { Table, Td, Th, Tr } from '@/components/ui/Table';
import { formatUsd } from '@/components/ui/format';
import type { Market, Stake } from '@/types';
import type { SerializableMarket } from '@/lib/markets';
import { aiSummary, stakeToken } from '@/lib/market-display';

type FeedFilter = 'ALL' | 'FOOTBALL' | 'CRYPTO' | 'YES' | 'NO';

const FILTERS: { id: FeedFilter; label: string }[] = [
  { id: 'ALL', label: 'All' },
  { id: 'FOOTBALL', label: 'Football' },
  { id: 'CRYPTO', label: 'Crypto' },
  { id: 'YES', label: 'YES' },
  { id: 'NO', label: 'NO' },
];
const PAGE_SIZE = 20;

interface FeedClientProps {
  initialStakes: Stake[];
  markets: SerializableMarket[];
  historyUnavailable?: boolean;
}

export default function FeedClient({ initialStakes, historyUnavailable = false }: FeedClientProps) {
  const [filter, setFilter] = useState<FeedFilter>('ALL');
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => initialStakes.filter((stake) => {
    const market = (stake as Stake & { market?: Market }).market;
    if (filter === 'FOOTBALL') return market?.category === 'football';
    if (filter === 'CRYPTO') return market?.category === 'crypto';
    // V1 stakes are Follow (0) / Fade (1) on chain; filter by the token the stake backs.
    if (filter === 'YES' || filter === 'NO') return stakeToken(stake.side, market?.agentPick) === filter;
    return true;
  }), [initialStakes, filter]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const rows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <PageContainer className="pt-8 pb-24 md:pb-16">
      <header className="mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-[28px] font-semibold tracking-tight text-ink sm:text-[32px]">Activity</h1>
          <p className="mt-1 text-sm text-ink-2">
            {historyUnavailable ? 'Activity history is recovering. Live markets still load from Arc.' : 'Recent trades on pool markets, newest first.'}
          </p>
        </div>
        <Segmented
          label="Filter activity"
          value={filter}
          onChange={(next) => { setFilter(next); setPage(1); }}
          items={FILTERS}
          className="max-w-full overflow-x-auto"
        />
      </header>

      {rows.length === 0 ? (
        <EmptyState
          title={historyUnavailable ? 'Activity history is unavailable' : 'No trades to show'}
          body={historyUnavailable ? 'The index is recovering. Try again in a few minutes.' : 'Live trades show in the activity column on the markets page.'}
          action={<Button href="/markets" variant="secondary">Browse markets</Button>}
        />
      ) : (
        <div className="rounded-xl border border-rule bg-panel">
          <Table>
            <thead className="border-b border-rule">
              <tr>
                <Th>Market</Th>
                <Th>Side</Th>
                <Th className="hidden md:table-cell">AI forecast</Th>
                <Th numeric>Amount</Th>
                <Th numeric className="hidden sm:table-cell">Time</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((stake) => {
                const market = (stake as Stake & { market?: Market }).market;
                const token = stakeToken(stake.side, market?.agentPick);
                const ai = market ? aiSummary(market) : null;
                return (
                  <Tr key={stake.id}>
                    <Td className="min-w-[180px] max-w-[520px]">
                      {market ? (
                        <Link href={`/market/${encodeURIComponent(market.marketId)}`} className="line-clamp-2 break-words font-medium text-ink hover:underline">{market.title}</Link>
                      ) : <span className="text-ink-3">Unknown market</span>}
                      <span className="mt-0.5 block font-mono text-xs text-ink-3">{stake.walletAddress.slice(0, 6)}…{stake.walletAddress.slice(-4)}</span>
                    </Td>
                    <Td><Chip tone={token === 'YES' ? 'yes' : 'no'}>{token}</Chip></Td>
                    <Td className="hidden md:table-cell">
                      {ai?.pick ? <span className="text-ai">{ai.pick}{ai.forecast ? ` · ${ai.forecast}` : ''}</span> : <span className="text-ink-3">None</span>}
                    </Td>
                    <Td numeric>{formatUsd(stake.amountUsdc)}</Td>
                    <Td numeric className="hidden sm:table-cell text-ink-2">
                      {new Date(stake.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
          {pages > 1 && (
            <nav aria-label="Pages" className="flex items-center justify-between border-t border-rule px-4 py-3 text-sm text-ink-2">
              <span>Page {page} of {pages}</span>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" disabled={page === 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
                <Button size="sm" variant="secondary" disabled={page === pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>Next</Button>
              </div>
            </nav>
          )}
        </div>
      )}
    </PageContainer>
  );
}
