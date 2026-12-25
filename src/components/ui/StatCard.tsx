import type { ReactNode } from 'react';
import { Info } from '@/components/ui/icons';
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
  /** Optional icon, drawn in a soft sage tile as on Notara. */
  icon?: ReactNode;
  className?: string;
}

/** One headline number with its label. */
export function StatCard({ label, value, hint, tone = 'neutral', icon, className }: StatCardProps) {
  return (
    <div className={cx('flex min-w-0 flex-col gap-2 rounded-2xl border border-rule/80 bg-panel p-4 shadow-card transition-[transform,box-shadow] duration-300 ease-out-expo hover:-translate-y-0.5 hover:shadow-lift motion-reduce:transform-none dark:shadow-none sm:p-5', className)}>
      {icon && <span aria-hidden className="mb-1 inline-flex h-9 w-9 items-center justify-center rounded-xl bg-select text-mark">{icon}</span>}
      <div className="flex items-center gap-1.5 text-[13px] font-medium text-ink-3">
        <span>{label}</span>
        {hint && (
          <Tooltip label={hint}>
            <Info aria-hidden className="h-3.5 w-3.5" />
            <span className="sr-only">About {label}</span>
          </Tooltip>
        )}
      </div>
      <div className={cx('break-words text-[22px] font-semibold leading-tight tracking-[-0.02em] num', TONE[tone])}>{value}</div>
    </div>
  );
}

export default StatCard;
