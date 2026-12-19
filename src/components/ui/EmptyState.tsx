import type { ReactNode } from 'react';
import { cx } from './cx';

/** An invitation, not an apology: what this space is for and the next step. */
export default function EmptyState({
  title, body, action, icon, className,
}: { title: string; body?: string; action?: ReactNode; icon?: ReactNode; className?: string }) {
  return (
    <div className={cx('flex flex-col items-start gap-3 rounded-2xl border border-dashed border-rule-strong bg-panel/40 px-6 py-10 sm:px-8', className)}>
      {icon && <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-select text-mark">{icon}</span>}
      <div className="space-y-1">
        <p className="text-[16px] font-semibold tracking-[-0.01em] text-ink">{title}</p>
        {body && <p className="max-w-reading text-sm text-ink-2">{body}</p>}
      </div>
      {action}
    </div>
  );
}
