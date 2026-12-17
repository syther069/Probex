'use client';

import { useEffect, useRef, useState } from 'react';
import { cx } from './cx';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * A number that rolls to its new value (ease-out, about 600 ms) instead of jumping.
 * The server render and the first paint show the final value; reduced motion skips the roll.
 * A missing value shows the fallback (a dash), never NaN.
 */
export default function NumberRoll({
  value, format, fallback = '—', duration = 600, className,
}: {
  value: number | null | undefined;
  format: (n: number) => string;
  fallback?: string;
  duration?: number;
  className?: string;
}) {
  const valid = typeof value === 'number' && Number.isFinite(value);
  const [shown, setShown] = useState<number | null>(valid ? value : null);
  const from = useRef<number | null>(null);

  useEffect(() => {
    if (!valid) { from.current = null; return; }
    const start = from.current ?? 0;
    from.current = value;
    // Every state update happens inside a frame; reduced motion (or no change) lands on the value in the first one.
    const length = prefersReducedMotion() || start === value ? 0 : duration;
    let frame = 0;
    const t0 = performance.now();
    const step = (now: number) => {
      const p = length === 0 ? 1 : Math.min(1, (now - t0) / length);
      const eased = 1 - Math.pow(1 - p, 3);
      setShown(start + (value - start) * eased);
      if (p < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [valid, value, duration]);

  return (
    <span className={cx('num', className)}>
      {/* Screen readers get the settled value, not every frame. */}
      <span aria-hidden>{!valid || shown === null ? fallback : format(shown)}</span>
      <span className="sr-only">{valid ? format(value) : fallback}</span>
    </span>
  );
}
