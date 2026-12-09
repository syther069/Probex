import { cx } from './cx';

/** YES share of 100%, with an optional gold tick for the AI forecast. */
export default function ProbabilityBar({
  yes, ai, className,
}: { yes: number | null | undefined; ai?: number | null; className?: string }) {
  const valid = typeof yes === 'number' && Number.isFinite(yes);
  const pct = valid ? Math.round(Math.min(1, Math.max(0, yes)) * 100) : null;
  const aiPct = typeof ai === 'number' && Number.isFinite(ai) ? Math.min(100, Math.max(0, ai * 100)) : null;
  return (
    <div
      role="meter"
      aria-label="Chance of yes"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct ?? undefined}
      className={cx('relative h-1.5 w-full overflow-hidden rounded-full', valid ? 'bg-no/35' : 'bg-sunken', className)}
    >
      {pct !== null && <span className="absolute inset-y-0 left-0 rounded-full bg-yes" style={{ width: `${pct}%` }} />}
      {aiPct !== null && <span aria-hidden className="absolute inset-y-[-2px] w-0.5 bg-ai" style={{ left: `${aiPct}%` }} />}
    </div>
  );
}
