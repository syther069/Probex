'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import Button from '@/components/ui/Button';
import type { OrderView } from '@/lib/exchange/types';
import { closedText } from '@/lib/exchange/messages';
import { amountText, matchedText, orderName } from '@/lib/exchange/words';
import { friendlyError } from '@/lib/v2-trade-ui';

const stateText = (o: OrderView): string => (o.state === 'done' ? 'Matched' : o.state === 'closed' ? (o.filled > 0n ? `Matched in part. The rest: ${closedText(o.reason).toLowerCase()}` : closedText(o.reason))
  : o.state === 'waiting' ? (o.filled > 0n ? 'Matched in part, the rest waits' : 'Waiting') : 'Matched, on its way to Arc');

/** This wallet's orders in the market, with a cancel button for the ones that wait. */
export default function YourOrders({ orders, unit, onCancel }: { orders: OrderView[]; unit: string; onCancel: (order: OrderView) => Promise<string> }) {
  const [busy, setBusy] = useState<string | null>(null);
  if (orders.length === 0) return null;
  const cancel = async (order: OrderView) => {
    setBusy(order.hash);
    try { toast.success(await onCancel(order)); } catch (error) { toast.error(friendlyError(error)); } finally { setBusy(null); }
  };
  return (
    <section aria-label="Your orders" className="space-y-2">
      <h3 className="text-[13px] font-medium text-ink-2">Your orders</h3>
      <ul className="divide-y divide-rule rounded-2xl border border-rule bg-sunken/50 px-4">
        {orders.slice(0, 8).map((o) => (
          <li key={o.hash} className="flex items-start justify-between gap-3 py-3 text-[13px]">
            <div className="min-w-0">
              <p className={`font-medium ${o.yes ? 'text-yes' : 'text-no'}`}>{orderName(o)}</p>
              <p className="text-ink-2">{amountText(o.amount, 'tokens')} · {stateText(o)}</p>
              {matchedText(o, unit) && <p className="mt-0.5 text-xs leading-relaxed text-ink-3">{matchedText(o, unit)}</p>}
            </div>
            {o.state === 'waiting' && (
              <Button size="sm" variant="secondary" loading={busy === o.hash} disabled={busy !== null} onClick={() => void cancel(o)} aria-label={`Cancel: ${orderName(o)}`}>Cancel</Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
