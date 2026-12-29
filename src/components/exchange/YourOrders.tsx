'use client';

import { useState } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import Button from '@/components/ui/Button';
import type { OrderView } from '@/lib/exchange/types';
import { closedText } from '@/lib/exchange/messages';
import { amountText, matchedText, orderName } from '@/lib/exchange/words';
import { friendlyError } from '@/lib/v2-trade-ui';
import type { OrderActions } from './useOrderActions';

const stateText = (o: OrderView): string => (o.state === 'done' ? 'Matched' : o.state === 'closed' ? (o.filled > 0n ? `Matched in part. The rest: ${closedText(o.reason).toLowerCase()}` : closedText(o.reason))
  : o.state === 'waiting' ? (o.filled > 0n ? 'Matched in part, the rest waits' : 'Waiting') : 'Matched, on its way to Arc');

const quiet = 'min-h-8 rounded-md text-xs font-medium text-ink-2 underline underline-offset-2 hover:text-ink disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta';

/**
 * Orders of this wallet, with two ways to cancel the ones that wait: free, asked of our server, or on Arc, which needs nobody.
 * `questionOf` names the market of each order, for a list over several markets.
 */
export default function YourOrders({ orders, unit, actions, questionOf, most = 8 }: {
  orders: OrderView[]; unit: string; actions: Pick<OrderActions, 'cancel' | 'cancelOnArc' | 'cancelAll'>; questionOf?: (market: string) => string | undefined; most?: number;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  if (orders.length === 0) return null;
  const run = async (id: string, act: () => Promise<string>) => {
    setBusy(id);
    try { toast.success(await act()); } catch (error) { toast.error(friendlyError(error)); } finally { setBusy(null); }
  };
  return (
    <section aria-label="Your orders" className="space-y-2">
      {!questionOf && <h3 className="text-[13px] font-medium text-ink-2">Your orders</h3>}
      <ul className={questionOf ? 'divide-y divide-rule overflow-hidden rounded-2xl border border-rule/80 bg-panel px-4 shadow-card dark:shadow-none sm:px-5' : 'divide-y divide-rule rounded-2xl border border-rule bg-sunken/50 px-4'}>
        {orders.slice(0, most).map((o) => (
          <li key={o.hash} className="flex items-start justify-between gap-3 py-3 text-[13px]">
            <div className="min-w-0">
              {questionOf && <Link href={`/market/${o.market}`} className="mb-1 block break-words text-[15px] font-medium leading-snug text-ink underline-offset-2 hover:underline">{questionOf(o.market) ?? o.market}</Link>}
              <p className={`font-medium ${o.yes ? 'text-yes' : 'text-no'}`}>{orderName(o)}</p>
              <p className="text-ink-2">{amountText(o.amount, 'tokens')} · {stateText(o)}</p>
              {matchedText(o, unit) && <p className="mt-0.5 text-xs leading-relaxed text-ink-3">{matchedText(o, unit)}</p>}
            </div>
            {o.state === 'waiting' && (
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Button size="sm" variant="secondary" loading={busy === o.hash} disabled={busy !== null} onClick={() => void run(o.hash, () => actions.cancel(o))} aria-label={`Cancel: ${orderName(o)}`}>Cancel</Button>
                <button type="button" disabled={busy !== null} onClick={() => void run(`arc-${o.hash}`, () => actions.cancelOnArc(o))} aria-label={`Cancel on Arc: ${orderName(o)}`} className={quiet}>{busy === `arc-${o.hash}` ? 'Cancelling…' : 'Cancel on Arc'}</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {orders.some((o) => o.state === 'waiting') && (
        <p className="text-xs leading-relaxed text-ink-3">
          Cancel is free: you sign, and our server takes the order off its list. Cancel on Arc costs a small network fee and holds in any case, also when our server does not answer.{' '}
          {questionOf ? null : <><button type="button" disabled={busy !== null} onClick={() => void run('all', actions.cancelAll)} className={quiet}>{busy === 'all' ? 'Cancelling…' : 'Cancel all on Arc'}</button>{' '}
          ends every order you signed until now, in every market. If this page cannot be opened, you find it in the <Link href="/portfolio" className="underline underline-offset-2 hover:text-ink">Portfolio</Link>.</>}
        </p>
      )}
    </section>
  );
}
