import { useId, type ReactNode } from 'react';
import { cx } from './cx';

/** CSS-only tooltip on hover and keyboard focus. The trigger is described by the tooltip text. */
export default function Tooltip({
  label, children, side = 'top', className,
}: { label: string; children: ReactNode; side?: 'top' | 'bottom'; className?: string }) {
  const id = useId();
  return (
    <span className={cx('group/tip relative inline-flex', className)}>
      <span aria-describedby={id} tabIndex={0} className="inline-flex rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta">
        {children}
      </span>
      <span
        role="tooltip"
        id={id}
        className={cx(
          'pointer-events-none absolute left-1/2 z-50 w-max max-w-[260px] -translate-x-1/2 rounded-lg border border-rule bg-panel px-2.5 py-1.5',
          'text-xs leading-snug text-ink-2 opacity-0 shadow-card transition-opacity duration-150',
          'group-hover/tip:opacity-100 group-focus-within/tip:opacity-100',
          side === 'top' ? 'bottom-full mb-2' : 'top-full mt-2',
        )}
      >
        {label}
      </span>
    </span>
  );
}
