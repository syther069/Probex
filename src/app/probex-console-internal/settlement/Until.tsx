'use client';

import { useRouter } from 'next/navigation';
import React, { useEffect, useSyncExternalStore } from 'react';
import { formatRemaining } from '@/components/ui/Countdown';

const STEP = 30;
const subscribe = (notify: () => void) => {
  const timer = setInterval(notify, STEP * 1_000);
  return () => clearInterval(timer);
};

/**
 * Time left until a moment, in seconds. It starts from the server's clock (`now`), so the first paint already shows it. With
 * `refresh` the page reloads its data at that moment, because the market then has a new next step.
 */
export default function Until({ at, now, refresh = false }: { at: number; now: number; refresh?: boolean }) {
  const router = useRouter();
  const clock = useSyncExternalStore(subscribe, () => Math.floor(Date.now() / 1_000 / STEP) * STEP, () => now);
  useEffect(() => {
    const wait = at * 1_000 - Date.now();
    // Longer waits than a day do not need a timer: the page is opened again before that.
    if (!refresh || wait <= 0 || wait > 86_400_000) return;
    const timer = setTimeout(() => router.refresh(), wait + 1_500);
    return () => clearTimeout(timer);
  }, [at, refresh, router]);
  return <time dateTime={new Date(at * 1_000).toISOString()} className="font-semibold text-ink">{at > clock ? `in ${formatRemaining((at - clock) * 1_000)}` : 'now'}</time>;
}
