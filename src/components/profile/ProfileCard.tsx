import type { ReactNode } from 'react';
import { cx } from '@/components/ui/cx';

export default function ProfileCard({ title, note, action, className, children }: {
  title?: string; note?: string; action?: ReactNode; className?: string; children: ReactNode;
}) {
  return (
    <section className={cx('rounded-2xl border border-rule/80 bg-panel p-5 shadow-card dark:shadow-none sm:p-6', className)}>
      {title && (
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{title}</h2>
            {note && <p className="mt-0.5 text-[13px] text-ink-3">{note}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
