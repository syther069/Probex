'use client';

import Link from 'next/link';
import Button from '@/components/ui/Button';
import Chip from '@/components/ui/Chip';
import { Table, Td, Th, Tr } from '@/components/ui/Table';
import { claimLabel } from '@/hooks/useMarketClaim';
import { formatDateTime } from '@/lib/format-time';
import { centsOf, marketStatusText } from '@/lib/market-facts';
import type { ClaimItem } from '@/lib/v2_1-claim';
import type { PortfolioPosition } from '@/lib/v2_1-portfolio';
import { cents, Pnl, shares, SideChip, usd } from './HistoryList';
import { orderPositions } from './orderPositions';

/** Where the market stands, for a position: the Markets page's words, and what a result still waits for. */
export function stageText(position: PortfolioPosition, now: number): string {
  switch (position.stage) {
    case 'trading': return position.facts ? marketStatusText(position.facts, now).time : 'Trading';
    case 'closed': return 'Trading has closed, waiting for the result';
    case 'proposed': {
      if (position.disputeDeadline === null) return 'Result proposed and disputed';
      return position.disputeDeadline > now
        ? `Result proposed. It can be disputed until ${formatDateTime(position.disputeDeadline * 1000)}`
        : 'Result proposed, dispute time is over, waiting to settle';
    }
    case 'resolved': return position.claim ? `${position.outcome} won` : `${position.outcome} won, so these shares pay nothing`;
    case 'voided': return 'Cancelled. Each share pays $0.50';
  }
}

/** Shares held now, claimable markets first. */
export default function PositionsTable({ positions, now, claimOf, onClaim, busy, ready }: {
  positions: PortfolioPosition[]; now: number;
  claimOf: (marketId: string) => ClaimItem | null; onClaim: (item: ClaimItem) => void; busy: (marketId: string) => boolean; ready: boolean;
}) {
  const rows = orderPositions(positions.map((p) => ({ ...p, claimable: claimOf(p.marketId) !== null }))).flatMap((p) =>
    (['YES', 'NO'] as const).flatMap((token) => {
      const side = token === 'YES' ? p.yes : p.no;
      return side ? [{ p, token, side, first: token === 'YES' || !p.yes }] : [];
    }));
  return (
    <div className="overflow-hidden rounded-2xl border border-rule/80 bg-panel shadow-card dark:shadow-none">
      <Table>
        <thead className="border-b border-rule">
          <tr>
            <Th>Market</Th>
            <Th>Side</Th>
            <Th numeric className="hidden md:table-cell">Shares</Th>
            <Th numeric className="hidden lg:table-cell">Average price</Th>
            <Th numeric className="hidden lg:table-cell">Price now</Th>
            <Th numeric>Value</Th>
            <Th numeric className="hidden sm:table-cell">Profit or loss</Th>
            <Th className="hidden text-right sm:table-cell"><span className="sr-only">Action</span></Th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ p, token, side, first }) => {
            const settled = p.stage === 'resolved' || p.stage === 'voided';
            const price = settled || p.yesPriceMicro === null ? null : centsOf(Number(p.yesPriceMicro) / 1e6, token);
            // V3 sends no average; what was put in over the shares held is the same until something is sold.
            const average = side.avgPriceMicro !== undefined ? side.avgPriceMicro
              : side.costRaw && BigInt(side.costRaw) > 0n ? String((BigInt(side.costRaw) * 1_000_000n) / BigInt(side.tokensRaw)) : null;
            const item = first ? claimOf(p.marketId) : null;
            const button = item && (
              <Button size="sm" onClick={() => onClaim(item)} disabled={!ready || busy(p.marketId)} loading={busy(p.marketId)}>{claimLabel(item.claim)}</Button>
            );
            return (
              <Tr key={`${p.marketId}-${token}`} className={p.claimable ? 'bg-success/5' : undefined}>
                <Td className="max-w-[420px] sm:min-w-[220px]">
                  {first ? (
                    <>
                      <Link href={`/market/${p.marketId}`} className="line-clamp-3 break-words font-medium text-ink underline-offset-2 hover:underline sm:line-clamp-2">
                        {p.question ?? p.marketId}
                      </Link>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
                        {p.facts && <Chip className="h-5 px-2 capitalize">{p.facts.category.toLowerCase()}</Chip>}
                        <span>{p.note ?? stageText(p, now)}</span>
                      </div>
                      {/* A phone has no room for the last column, and a claim must never need scrolling. */}
                      {button && <div className="mt-2.5 sm:hidden">{button}</div>}
                    </>
                  ) : <span className="sr-only">{p.question ?? p.marketId}</span>}
                </Td>
                <Td><SideChip side={token} /></Td>
                <Td numeric className="hidden md:table-cell">{shares(side.tokensRaw)}</Td>
                <Td numeric className="hidden lg:table-cell">{cents(average)}</Td>
                <Td numeric className="hidden lg:table-cell">{price ?? '—'}</Td>
                <Td numeric>{usd(side.valueRaw)}</Td>
                <Td numeric className="hidden sm:table-cell"><Pnl raw={side.pnlRaw} /></Td>
                <Td className="hidden text-right sm:table-cell">{button}</Td>
              </Tr>
            );
          })}
        </tbody>
      </Table>
    </div>
  );
}
