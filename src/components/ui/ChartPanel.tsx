import type { ReactNode } from 'react';
import { cx } from './cx';

export type ChartRole = 'page' | 'panel' | 'sunken' | 'ink' | 'ink-2' | 'ink-3' | 'rule' | 'cta' | 'yes' | 'no' | 'ai' | 'success' | 'danger' | 'info';

/** A theme colour for chart libraries that need a colour string (follows light and dark). */
export function chartColor(role: ChartRole, alpha?: number): string {
  return alpha === undefined ? `rgb(var(--c-${role}))` : `rgb(var(--c-${role}) / ${alpha})`;
}

/** A titled panel for one chart, with an honest empty state instead of an empty chart. */
export default function ChartPanel({
  title, description, empty, emptyText, height = 280, action, className, children,
}: {
  title: string;
  description?: string;
  empty: boolean;
  emptyText: string;
  height?: number;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cx('flex min-w-0 flex-col rounded-2xl border border-rule/80 bg-panel p-5 shadow-card dark:shadow-none sm:p-6', className)}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{title}</h2>
          {description && <p className="mt-0.5 text-[13px] leading-relaxed text-ink-3">{description}</p>}
        </div>
        {action}
      </div>
      <div className="min-w-0" style={{ height }}>
        {empty ? (
          <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-rule-strong bg-sunken/40 px-4 text-center text-sm text-ink-2">
            {emptyText}
          </div>
        ) : children}
      </div>
    </section>
  );
}
