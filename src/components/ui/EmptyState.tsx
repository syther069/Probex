import type { ReactNode } from 'react';
import { cx } from './cx';

/** An invitation, not an apology: what this space is for and the next step. */
export default function EmptyState({
  title, body, action, icon, className,
}: { title: string; body?: string; action?: ReactNode; icon?: ReactNode; className?: string }) {
  return (
    <div className={cx('flex flex-col items-start gap-3 rounded-xl border border-dashed border-rule-strong px-6 py-10', className)}>
      {icon && <span className="text-ink-3">{icon}</span>}
      <div className="space-y-1">
        <p className="text-[15px] font-medium text-ink">{title}</p>
        {body && <p className="max-w-reading text-sm text-ink-2">{body}</p>}
      </div>
      {action}
    </div>
  );
}
