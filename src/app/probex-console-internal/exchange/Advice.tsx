'use client';

import Chip from '@/components/ui/Chip';
import type { OfficialReading } from '@/lib/admin/official-result';
import type { Hex } from 'viem';
import { RESULT_NAME, RESULT_TONE } from './MarketItem';
import { useArcMarket } from './useConsole';

/** What the official source says, beside what is proposed on Arc. It is advice: nothing here chooses or sends a result. */
export default function Advice({ id, reading, readAt }: { id: Hex; reading: OfficialReading | null; readAt: string }) {
  const market = useArcMarket(id);
  const proposed = market && (market.status === 'proposed' || market.status === 'disputed') ? market.outcome : null;
  const answer = reading?.answer === 'YES' ? 'yes' : reading?.answer === 'NO' ? 'no' : null;
  return <div className="space-y-2 rounded-xl border border-rule bg-sunken/60 p-3">
    <p className="flex flex-wrap items-center gap-2 text-sm"><span className="text-ink-2">The source says</span>{answer ? <Chip tone={RESULT_TONE[answer]}>{RESULT_NAME[answer]}</Chip> : <Chip tone="warning">Cannot tell</Chip>}</p>
    {!proposed ? null : !answer ? <p className="text-xs text-warning">Compare the proposed result with the source yourself, while it can still be disputed.</p>
      : proposed === answer ? <p className="text-xs text-success">The proposed result matches the source.</p>
        : <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm font-bold text-danger">The proposal looks wrong. The source says {RESULT_NAME[answer]}, and {RESULT_NAME[proposed]} is proposed.{market?.status === 'proposed' ? ' Without a dispute it becomes final.' : ''}</p>}
    <p className="text-xs text-ink-2 [overflow-wrap:anywhere]">{reading
      ? <>{reading.value ? `${reading.value}. ` : ''}{reading.reason} <a className="underline" href={reading.sourceUrl} target="_blank" rel="noopener noreferrer nofollow">Open source</a></>
      : 'No program reads this source. Read it yourself and choose.'} Read {readAt.slice(0, 16).replace('T', ' ')} UTC.</p>
  </div>;
}
