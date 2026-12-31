import type { Book } from '@/lib/exchange/types';
import { amountText } from '@/lib/exchange/words';

const MOST = 5;

/**
 * What waits on each side right now: at which price, and how much. Somebody's order can be gone a moment later. In a full market
 * two buys that fit wait beside each other, so it does not say that they can be bought.
 */
export default function WaitingOrders({ book, full = false }: { book: Book; full?: boolean }) {
  const sides = [
    { token: 'YES', color: 'text-yes', rows: book.asks.map((l) => ({ cents: l.cents, amount: l.amount })) },
    { token: 'NO', color: 'text-no', rows: book.bids.map((l) => ({ cents: 100 - l.cents, amount: l.amount })) },
  ];
  return (
    <section aria-label="Waiting orders" className="space-y-2">
      <h3 className="text-[13px] font-medium text-ink-2">{full || sides.every(({ rows }) => rows.length === 0) ? 'Waiting orders' : 'You can buy now'}</h3>
      <div className="grid grid-cols-2 gap-2.5">
        {sides.map(({ token, color, rows }) => (
          <div key={token} className="rounded-2xl border border-rule bg-sunken/50 px-3.5 py-3">
            <p className={`text-[12.5px] font-medium ${color}`}>{token}</p>
            {rows.length === 0 ? <p className="mt-1.5 text-[12.5px] text-ink-3">Nobody waits</p> : (
              <ul className="mt-1.5 space-y-1 font-mono text-[12.5px] text-ink num">
                {rows.slice(0, MOST).map((r) => <li key={r.cents} className="flex justify-between gap-2"><span>{r.cents}¢</span><span className="text-ink-2">{amountText(r.amount, '').trim()}</span></li>)}
              </ul>
            )}
          </div>
        ))}
      </div>
      <p className="text-[12px] text-ink-3">Tokens per price, from orders that wait. A winning token pays 1 USDC.</p>
    </section>
  );
}
