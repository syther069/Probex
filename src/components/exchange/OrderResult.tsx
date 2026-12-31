'use client';

import { CheckCircle2, Clock, Loader2, XCircle } from 'lucide-react';
import InkLink from '@/components/ui/InkLink';
import { orderResult, type Result } from '@/lib/exchange/words';
import type { OrderView } from '@/lib/exchange/types';

const LOOK: Record<Result['tone'], { box: string; icon: React.ReactNode }> = {
  done: { box: 'border-success/40 bg-success/10', icon: <CheckCircle2 aria-hidden size={18} className="mt-0.5 shrink-0 text-success" /> },
  busy: { box: 'border-info/40 bg-info/10', icon: <Loader2 aria-hidden size={18} className="mt-0.5 shrink-0 animate-spin text-info" /> },
  waiting: { box: 'border-rule bg-sunken', icon: <Clock aria-hidden size={18} className="mt-0.5 shrink-0 text-ink-2" /> },
  closed: { box: 'border-rule bg-sunken', icon: <XCircle aria-hidden size={18} className="mt-0.5 shrink-0 text-ink-2" /> },
};

/** What became of an order, in words. A match counts as done only when Arc has confirmed it. */
export default function OrderResult({ order, unit, explorer, full }: { order: OrderView; unit: string; explorer: string | null; full?: string | null }) {
  const { tone, title, text } = orderResult(order, unit, full);
  const tx = order.fills.findLast((f) => f.tx)?.tx;
  return (
    <div role="status" className={`flex gap-2.5 rounded-lg border p-3 text-sm ${LOOK[tone].box}`}>
      {LOOK[tone].icon}
      <div className="min-w-0">
        <p className="font-medium text-ink">{title}</p>
        <p className="mt-0.5 leading-relaxed text-ink-2">{text}</p>
        {tx && explorer ? <InkLink href={`${explorer}/tx/${tx}`} external className="mt-1 text-xs">See it on Arc</InkLink> : null}
      </div>
    </div>
  );
}
