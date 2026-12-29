import type { ReactNode } from 'react';
import Chip from '@/components/ui/Chip';
import { cx } from '@/components/ui/cx';
import { formatUsd } from '@/components/ui/format';
import InkLink from '@/components/ui/InkLink';
import { formatSpan, type MarketResult } from '@/lib/analytics';
import { formatDateTime } from '@/lib/format-time';
import { Fold, InfoTip, MarketLink, PANEL } from './parts';
import { TIPS, type Tip, type Tips } from './tips';

const SHOWN = 6;
const WORD = { YES: 'YES', NO: 'NO', CANCELLED: 'cancelled' } as const;
const TONE = { YES: 'yes', NO: 'no', CANCELLED: 'warning' } as const;

function Fact({ label, tip, children, wide = false }: { label: string; tip?: Tip | false; children: ReactNode; wide?: boolean }) {
  return (
    <div className={cx('min-w-0', wide && 'col-span-2')}>
      <dt className="flex items-center gap-1 text-xs text-ink-3">{label}{tip && <InfoTip tip={tip} />}</dt>
      <dd className="mt-0.5 break-words text-sm text-ink">{children}</dd>
    </div>
  );
}

const hasPrice = (r: MarketResult) => r.observed !== null && Number.isFinite(Number(r.observed.value));

/** What happened between the proposal and the final result. */
function disputeText({ disputed, disputeSeconds, proposal, result }: MarketResult): string {
  if (disputed === null) return `${formatSpan(disputeSeconds)}. Not known if it was disputed`;
  if (proposal === null) return 'There was nothing to dispute';
  const ruling = !disputed || !proposal ? '' : proposal.result === result ? ', and the ruling kept it' : `, and the ruling changed it from ${WORD[proposal.result]} to ${WORD[result]}`;
  return `${formatSpan(disputeSeconds)}. ${disputed ? `It was disputed${ruling}` : 'Nobody disputed it'}`;
}

/** `tips`: which labels get an icon. Only the first market with a label explains it, so the list stays calm. */
function Proof({ result: r, explorer, tips, words }: { result: MarketResult; explorer: string | null; tips: { labels: boolean; price: boolean }; words: Tips }) {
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
        {r.observed && hasPrice(r) && (
          <Fact label={words.price.label} tip={tips.price && words.price} wide>
            {formatUsd(Number(r.observed.value))}{r.observed.at && <span className="text-ink-2"> at {formatDateTime(r.observed.at)}</span>}
          </Fact>
        )}
        <Fact label={words.closed.label} tip={tips.labels && words.closed}>{time(r.closedAt)}</Fact>
        {r.proposal !== undefined && <Fact label="Proposed">{r.proposal ? time(r.proposal.at) : 'Nobody proposed a result in time'}</Fact>}
        <Fact label="Final">{time(r.finalAt)}</Fact>
        <Fact label={words.toFinal.label} tip={tips.labels && words.toFinal}>{r.secondsToFinal === null ? 'Unknown' : formatSpan(r.secondsToFinal)}</Fact>
        <Fact label={words.dispute.label} tip={tips.labels && words.dispute}>{disputeText(r)}</Fact>
        {explorer && (r.proposedTx || r.finalTx) && (
          <Fact label={words.onArc.label} tip={tips.labels && words.onArc} wide>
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

/** `explorer`: null on a private chain, which has none. */
export default function Settlements({ results, explorer, words = TIPS }: { results: MarketResult[]; explorer: string | null; words?: Tips }) {
  if (results.length === 0) return <p className="text-[15px] text-ink-2">No market has a final result yet. The proof for each one appears here.</p>;
  const firstPrice = results.find(hasPrice);
  const list = (rows: MarketResult[]) => (
    <ul className="grid gap-3 sm:gap-4 lg:grid-cols-2">
      {rows.map((r) => <Proof key={r.marketId} result={r} explorer={explorer} tips={{ labels: r === results[0], price: r === firstPrice }} words={words} />)}
    </ul>
  );
  const older = results.slice(SHOWN);
  return (
    <>
      {list(results.slice(0, SHOWN))}
      {older.length > 0 && <Fold title={`Show ${older.length} older ${older.length === 1 ? 'result' : 'results'}`} className="mt-3">{list(older)}</Fold>}
    </>
  );
}
