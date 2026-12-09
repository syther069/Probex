import type { ReactNode } from 'react';
import { cx } from '@/components/ui/cx';

/** A titled, anchorable block in the market detail reading column. */
export default function DetailSection({
  id, title, description, action, children, className,
}: { id: string; title: string; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={cx('scroll-mt-20 space-y-4', className)}>
      <div className="flex items-end justify-between gap-4 border-b border-rule pb-3">
        <div className="min-w-0">
          <h2 id={`${id}-title`} className="text-lg font-semibold tracking-[-0.01em] text-ink">{title}</h2>
          {description && <p className="mt-1 max-w-reading text-sm text-ink-2">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
