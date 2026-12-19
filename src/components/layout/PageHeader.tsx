import type { ReactNode } from 'react';
import { cx } from '@/components/ui/cx';

/** Page title block in the Notara rhythm: a large tight title, one plain sentence, actions on the right. */
export default function PageHeader({ title, sub, actions, className }: { title: string; sub?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cx('mb-7 flex flex-wrap items-end justify-between gap-4', className)}>
      <div className="max-w-2xl">
        <h1 className="text-[clamp(28px,2.4vw+14px,40px)] font-semibold leading-[1.08] tracking-[-0.035em] text-ink">{title}</h1>
        {sub && <p className="mt-2 text-[15px] leading-relaxed text-ink-2">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
