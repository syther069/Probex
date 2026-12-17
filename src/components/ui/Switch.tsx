'use client';

import { useId } from 'react';
import { cx } from './cx';

/** An on/off switch with a visible label. Space and Enter toggle it (it is a native button). */
export default function Switch({
  checked, onChange, label, className,
}: { checked: boolean; onChange: (next: boolean) => void; label: string; className?: string }) {
  const id = useId();
  return (
    <span className={cx('inline-flex items-center gap-2', className)}>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cx(
          'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-200',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta focus-visible:ring-offset-2 focus-visible:ring-offset-page',
          checked ? 'border-cta bg-cta' : 'border-rule-strong bg-sunken',
        )}
      >
        <span
          aria-hidden
          className={cx(
            'absolute left-0.5 h-3.5 w-3.5 rounded-full shadow-card transition-transform duration-200 ease-out',
            checked ? 'translate-x-4 bg-on-cta' : 'translate-x-0 bg-ink-3',
          )}
        />
      </button>
      <label htmlFor={id} className="cursor-pointer select-none text-sm text-ink-2">{label}</label>
    </span>
  );
}
