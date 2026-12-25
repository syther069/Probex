import Chip from '@/components/ui/Chip';
import type { Suggestion } from '@/lib/admin/suggested-result';
import type { ProposeChoice } from '@/lib/x-intents-settle';

const CHOICE: Record<ProposeChoice, string> = { YES: 'YES', NO: 'NO', VOID: 'Void' };
const tone = { YES: 'yes', NO: 'no', VOID: 'neutral' } as const;

/** How a proposal on chain compares with the source. Only a verified answer can call it wrong. */
function Proposed({ proposed, answer }: { proposed: ProposeChoice; answer: Suggestion['answer'] }) {
  if (!answer) return <p className="text-xs text-warning">Compare the proposed result with the source yourself while it can still be disputed.</p>;
  return proposed === answer ? <p className="text-xs text-success">The proposed result matches the source.</p>
    : <p role="alert" className="text-xs font-bold text-danger">The source says {answer}, but {CHOICE[proposed]} was proposed. Dispute it on the market page before the window ends.</p>;
}

/** What the sources say about a closed market, for the owner to compare. It is information only and sends nothing. */
export default function ResultPanel({ suggestion: s, proposed }: { suggestion: Suggestion; proposed: ProposeChoice | null }) {
  return <div className="space-y-2 rounded-xl border border-rule bg-sunken/60 p-3">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
      {proposed ? <span className="flex items-center gap-2"><span className="text-ink-2">Proposed on chain</span><Chip tone={tone[proposed]}>{CHOICE[proposed]}</Chip></span> : null}
      <span className="flex items-center gap-2"><span className="text-ink-2">Actual result</span>{s.answer ? <Chip tone={tone[s.answer]}>{s.answer}</Chip> : <Chip tone="warning">Cannot tell</Chip>}</span>
    </div>
    {proposed ? <Proposed proposed={proposed} answer={s.answer} /> : null}
    {s.lines.length ? <dl className="space-y-1 text-xs">{s.lines.map((l) => <div key={l.label} className="break-words">
      <dt className="inline text-ink-2">{l.label}: </dt>
      <dd className="inline text-ink">{l.text}{l.url ? <> <a className="underline" href={l.url} target="_blank" rel="noopener noreferrer nofollow">Open source</a></> : null}</dd>
    </div>)}</dl> : null}
    <p className="text-xs text-ink-2">{s.reason} Read {s.readAt.slice(0, 16).replace('T', ' ')} UTC.</p>
  </div>;
}
