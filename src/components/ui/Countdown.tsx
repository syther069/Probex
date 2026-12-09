'use client';

import { useSyncExternalStore } from 'react';
import { cx } from './cx';

export function formatRemaining(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  if (ms <= 0) return 'Closed';
  const minutes = Math.floor(ms / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${Math.max(1, mins)}m`;
}

function subscribeClock(notify: () => void) {
  const timer = setInterval(notify, 30_000);
  return () => clearInterval(timer);
}

/** Time left until a deadline, refreshed every 30 seconds. Renders a dash on the server. */
export default function Countdown({ to, className }: { to: Date | number; className?: string }) {
  const target = typeof to === 'number' ? to : to.getTime();
  const now = useSyncExternalStore(subscribeClock, () => Math.floor(Date.now() / 30_000) * 30_000, () => null);
  return (
    <time dateTime={new Date(target).toISOString()} className={cx('num font-mono', className)}>
      {now === null ? '—' : formatRemaining(target - now)}
    </time>
  );
}
