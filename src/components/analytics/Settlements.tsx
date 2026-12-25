import type { ReactNode } from 'react';
import Chip from '@/components/ui/Chip';
import { cx } from '@/components/ui/cx';
import { formatUsd } from '@/components/ui/format';
import InkLink from '@/components/ui/InkLink';
import { formatSpan, type MarketResult } from '@/lib/analytics';
import { formatDateTime } from '@/lib/format-time';
import { Fold, MarketLink, PANEL } from './parts';

const SHOWN = 6;
const TONE = { YES: 'yes', NO: 'no', CANCELLED: 'warning' } as const;

function Fact({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={cx('min-w-0', wide && 'col-span-2')}>
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="mt-0.5 break-words text-sm text-ink">{children}</dd>
    </div>
  );
}

function Proof({ result: r, explorer }: { result: MarketResult; explorer: string }) {
  const time = (at: number | null) => (at === null ? 'Unknown' : formatDateTime(at * 1000));
  return (
    <li className={cx(PANEL, 'flex min-w-0 flex-col p-5 sm:p-6')}>
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 text-[15px] leading-snug"><MarketLink id={r.marketId} className="font-semibold">{r.question}</MarketLink></h3>
        <Chip tone={TONE[r.result]} className="shrink-0">{r.result === 'CANCELLED' ? 'Cancelled' : r.result}</Chip>
      </div>
      {r.rule && <p className="mt-2 text-[13px] leading-relaxed text-ink-2">{r.rule}</p>}
      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-rule pt-4">
        <Fact label="Source" wide>
          {r.sourceUrl ? <InkLink href={r.sourceUrl} external>{r.sourceName ?? r.sourceUrl}</InkLink> : r.sourceName ?? 'Unknown'}
        </Fact>
        {r.observed && Number.isFinite(Number(r.observed.value)) && (
          <Fact label="Price read" wide>
            {formatUsd(Number(r.observed.value))}{r.observed.at && <span className="text-ink-2"> at {formatDateTime(r.observed.at)}</span>}
          </Fact>
        )}
        <Fact label="Closed">{time(r.closedAt)}</Fact>
        <Fact label="Final">{time(r.finalAt)}</Fact>
        <Fact label="Close to final">{r.secondsToFinal === null ? 'Unknown' : formatSpan(r.secondsToFinal)}</Fact>
        <Fact label="Time to dispute">{formatSpan(r.disputeSeconds)}. {r.disputed ? 'It was disputed' : 'Nobody disputed it'}</Fact>
        {(r.proposedTx || r.finalTx) && (
          <Fact label="On Arc" wide>
            <span className="flex flex-wrap gap-x-4 gap-y-1">
              {r.proposedTx && <InkLink href={`${explorer}/tx/${r.proposedTx}`} external>Result proposed</InkLink>}
              {r.finalTx && <InkLink href={`${explorer}/tx/${r.finalTx}`} external>{r.result === 'CANCELLED' ? 'Cancelled' : 'Result final'}</InkLink>}
            </span>
          </Fact>
        )}
      </dl>
    </li>
  );
}

export default function Settlements({ results, explorer }: { results: MarketResult[]; explorer: string }) {
  if (results.length === 0) return <p className="text-[15px] text-ink-2">No market has a final result yet. The proof for each one appears here.</p>;
  const list = (rows: MarketResult[]) => (
    <ul className="grid gap-3 sm:gap-4 lg:grid-cols-2">{rows.map((r) => <Proof key={r.marketId} result={r} explorer={explorer} />)}</ul>
  );
  const older = results.slice(SHOWN);
  return (
    <>
      {list(results.slice(0, SHOWN))}
      {older.length > 0 && <Fold title={`Show ${older.length} older ${older.length === 1 ? 'result' : 'results'}`} className="mt-3">{list(older)}</Fold>}
    </>
  );
}
