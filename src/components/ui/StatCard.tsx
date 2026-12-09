import { Info } from 'lucide-react';
import Tooltip from './Tooltip';
import { cx } from './cx';

export type StatTone = 'neutral' | 'success' | 'danger' | 'ai';

const TONE: Record<StatTone, string> = {
  neutral: 'text-ink',
  success: 'text-success',
  danger: 'text-danger',
  ai: 'text-ai',
};

export interface StatCardProps {
  label: string;
  value: string;
  /** What the number means; shown in a tooltip on the info icon. */
  hint?: string;
  tone?: StatTone;
  className?: string;
}

/** One headline number with its label. */
export function StatCard({ label, value, hint, tone = 'neutral', className }: StatCardProps) {
  return (
    <div className={cx('flex min-w-0 flex-col gap-1.5 rounded-xl border border-rule bg-panel p-4', className)}>
      <div className="flex items-center gap-1.5 text-xs text-ink-3">
        <span>{label}</span>
        {hint && (
          <Tooltip label={hint}>
            <Info aria-label={`About ${label}`} className="h-3.5 w-3.5" />
          </Tooltip>
        )}
      </div>
      <div className={cx('break-words font-mono text-xl font-medium num', TONE[tone])}>{value}</div>
    </div>
  );
}

export default StatCard;
