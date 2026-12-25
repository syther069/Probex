'use client';

import PositionsTable from '@/app/portfolio/PositionsTable';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import EmptyState from '@/components/ui/EmptyState';
import Skeleton from '@/components/ui/Skeleton';
import { StatCard } from '@/components/ui/StatCard';
import { formatUsdc } from '@/components/ui/format';
import { useGlobalTime } from '@/hooks/useGlobalTime';
import { heldPositions, summarize } from '@/lib/profile-record';
import type { PublicRecord } from '@/lib/profile-public';
import type { PortfolioPosition } from '@/lib/v2_1-portfolio';
import TradeHistory from './TradeHistory';

const heading = 'text-lg font-semibold tracking-[-0.01em] text-ink';
const nothing = () => undefined;

export function RecordSkeleton() {
  return (
    <div className="mt-8 space-y-6" role="status" aria-label="Loading positions and history">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[124px] rounded-2xl" />)}</div>
      <div className="space-y-2"><Skeleton className="h-14" /><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
    </div>
  );
}

/** The clock ticks every second. Only this table shows a time left, so only this table is drawn again. */
function LivePositions({ positions, renderedAt }: { positions: PortfolioPosition[]; renderedAt?: number }) {
  return <PositionsTable positions={positions} now={useGlobalTime(renderedAt)} claimOf={() => null} onClaim={nothing} busy={() => false} ready={false} />;
}

/** Summary, open positions and trades. A part that is not given is not mentioned: its owner did not switch it on. */
export default function ProfileRecord({ record, renderedAt, action }: { record: PublicRecord; renderedAt?: number; action?: React.ReactNode }) {
  const { testnet, explorer } = useTradeNetwork();
  const { positions, history } = record;
  const held = positions && heldPositions(positions);
  const sum = summarize(positions, history);
  const usdc = (n: number | null) => formatUsdc(n, { test: testnet });
  return (
    <div className="mt-8 space-y-8">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {held && <StatCard label="Open positions" value={usdc(sum.value)} hint="What the shares held now are worth at the market price, or what they pay once the result is in." />}
        {history && (
          <>
            <StatCard
              label="Profit and loss" tone={!sum.pnl ? 'neutral' : sum.pnl > 0 ? 'success' : 'danger'} value={sum.pnl === null ? '—' : `${sum.pnl > 0 ? '+' : ''}${usdc(sum.pnl)}`}
              hint={`Over the markets listed below: what came back and what is still held, minus what was paid.${sum.unknown ? ' Markets with unknown amounts are left out.' : ''}`}
            />
            <StatCard label="Markets traded" value={String(sum.markets)} hint="Markets in the history below." />
            <StatCard label="Won" value={sum.decided ? `${sum.won} of ${sum.decided}` : '—'} hint="Of the markets that ended with a result while shares were held." />
          </>
        )}
      </div>
      {held && (
        <section aria-labelledby="profile-positions" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3"><h2 id="profile-positions" className={heading}>Open positions</h2>{action}</div>
          {held.length > 0
            ? <LivePositions positions={held} renderedAt={renderedAt} />
            : <EmptyState title="No open positions" />}
        </section>
      )}
      {history && (
        <section aria-labelledby="profile-history" className="space-y-3">
          <h2 id="profile-history" className={heading}>Trades and history</h2>
          {history.length > 0 ? <TradeHistory entries={history} explorer={explorer} /> : <EmptyState title="No trades to show" />}
        </section>
      )}
    </div>
  );
}
