'use client';

import { useState } from 'react';
import Segmented from '@/components/ui/Segmented';

type Times = { cutoff: number; dispute: number };
type Kind = 'price' | 'event';
const say = (seconds: number) => (seconds % 3600 === 0 ? `${seconds / 3600} ${seconds === 3600 ? 'hour' : 'hours'}` : `${seconds / 60} minutes`);

/** The fixed waits of a new market, for both kinds. */
export default function DocsTimeline({ price, event }: { price: Times; event: Times }) {
  const [kind, setKind] = useState<Kind>('price');
  const t = kind === 'price' ? price : event;
  const parts = [
    { name: 'Trading stops', wait: `${say(t.cutoff)} before the close`, tone: 'bg-ai', grow: 1 },
    { name: 'Result proposed', wait: kind === 'price' ? 'After the closing price is read' : 'After the source has published', tone: 'bg-info', grow: 2 },
    { name: 'Time to dispute', wait: say(t.dispute), tone: 'bg-mark', grow: 3 },
    { name: 'Final', wait: 'Winners can claim', tone: 'bg-success', grow: 1 },
  ];
  return (
    <figure className="anim-rise my-8 rounded-xl border border-rule bg-panel p-4 shadow-card sm:p-6">
      <figcaption className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm font-semibold tracking-[-0.01em] text-ink">Waiting times of a new market</span>
        <Segmented size="sm" label="Kind of market" value={kind} onChange={setKind} items={[{ id: 'price', label: 'Price market' }, { id: 'event', label: 'Event market' }]} />
      </figcaption>
      <ol key={kind} className="grid gap-4 sm:flex sm:gap-2" aria-live="polite">
        {parts.map((p, i) => (
          <li key={p.name} className="min-w-0" style={{ flexGrow: p.grow, flexBasis: 0 }}>
            <span aria-hidden className={`anim-grow block h-1.5 rounded-full ${p.tone}`} style={{ animationDelay: `${i * 160}ms` }} />
            <span className="mt-2.5 block text-[13px] font-semibold text-ink">{p.name}</span>
            <span className="mt-0.5 block text-xs leading-snug text-ink-2">{p.wait}</span>
          </li>
        ))}
      </ol>
    </figure>
  );
}
