'use client';

import { useId, useState } from 'react';
import { estimateShares } from '@/lib/docs-payout';
import Segmented from '@/components/ui/Segmented';
import s from './docs.module.css';

const AMOUNTS = [{ id: '5', label: '5' }, { id: '10', label: '10' }, { id: '25', label: '25' }, { id: '100', label: '100' }] as const;
type Amount = (typeof AMOUNTS)[number]['id'];

/** What a buy at a price can pay. An estimate for a deep pool, and it says so. */
export default function DocsPayout() {
  const id = useId();
  const [cents, setCents] = useState(40);
  const [amount, setAmount] = useState<Amount>('10');
  const usdc = Number(amount);
  const shares = estimateShares(usdc, cents / 100);
  const rows = [
    { label: 'About how many shares', value: shares.toFixed(2), tone: 'text-ink' },
    { label: 'If you are right, you get', value: `${shares.toFixed(2)} USDC`, tone: 'text-yes' },
    { label: 'If you are wrong, you get', value: '0.00 USDC', tone: 'text-no' },
  ];
  return (
    <figure className="anim-rise my-8 rounded-xl border border-rule bg-panel p-4 shadow-card sm:p-6">
      <figcaption className="text-sm font-semibold tracking-[-0.01em] text-ink">Payout calculator</figcaption>
      <div className="mt-5 grid gap-6 sm:grid-cols-2">
        <div className="space-y-5">
          <div>
            <label htmlFor={id} className="flex items-baseline justify-between text-sm text-ink-2">
              Price of one share <span className="num font-mono text-base font-semibold text-ink">{cents}¢</span>
            </label>
            <input id={id} type="range" min={2} max={98} value={cents} onChange={(e) => setCents(Number(e.target.value))} className={s.range} aria-valuetext={`${cents} cents, a ${cents}% chance`} />
            <p className="text-xs text-ink-3">The market sees about a {cents}% chance.</p>
          </div>
          <div>
            <p className="mb-2 text-sm text-ink-2">You pay (USDC)</p>
            <Segmented items={[...AMOUNTS]} value={amount} onChange={setAmount} label="Amount in USDC" className="w-full" />
          </div>
        </div>
        <dl className="divide-y divide-rule rounded-lg bg-sunken px-4" aria-live="polite">
          {rows.map((r) => (
            <div key={r.label} className="flex items-baseline justify-between gap-3 py-3.5">
              <dt className="text-sm text-ink-2">{r.label}</dt>
              <dd className={`num font-mono text-[15px] font-semibold ${r.tone}`}>{r.value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <p className="mt-4 text-xs leading-relaxed text-ink-3">
        Both fees are counted. The move in price from your own trade is not, and in a small market it can be large. The trade panel always shows the real numbers before you confirm.
      </p>
    </figure>
  );
}
