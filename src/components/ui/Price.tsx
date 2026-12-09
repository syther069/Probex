'use client';

import { useEffect, useRef, useState } from 'react';
import { cx } from './cx';
import { formatCents, formatPct } from './format';

const SIZES = { sm: 'text-sm', md: 'text-base', lg: 'text-2xl', xl: 'text-[40px] leading-none tracking-[-0.02em]' } as const;

/**
 * A live price in mono tabular figures. When the value changes it flashes the YES or NO tint briefly
 * (the global reduced-motion rule turns the flash into an instant change).
 */
export default function Price({
  value, unit = 'cents', size = 'md', className,
}: { value: number | null | undefined; unit?: 'cents' | 'pct'; size?: keyof typeof SIZES; className?: string }) {
  const previous = useRef(value);
  const [flash, setFlash] = useState<'up' | 'down' | null>(null);

  useEffect(() => {
    const before = previous.current;
    previous.current = value;
    if (typeof before !== 'number' || typeof value !== 'number' || before === value) return;
    setFlash(value > before ? 'up' : 'down');
    const timer = setTimeout(() => setFlash(null), 600);
    return () => clearTimeout(timer);
  }, [value]);

  return (
    <span
      className={cx(
        'num font-mono font-medium text-ink rounded-sm px-0.5 -mx-0.5 transition-colors duration-500 ease-out-expo',
        flash === 'up' && 'bg-yes-subtle',
        flash === 'down' && 'bg-no-subtle',
        SIZES[size],
        className,
      )}
    >
      {unit === 'pct' ? formatPct(value) : formatCents(value)}
    </span>
  );
}
