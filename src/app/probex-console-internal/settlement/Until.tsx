'use client';

import { useRouter } from 'next/navigation';
import React, { useSyncExternalStore } from 'react';
import { formatRemaining } from '@/components/ui/Countdown';

const STEP = 30;
const subscribe = (notify: () => void) => {
  const timer = setInterval(notify, STEP * 1_000);
  return () => clearInterval(timer);
};

/**
 * Time left until a moment, in seconds. It starts from the server's clock (`now`), so the first paint already shows it. With
 * `changesStage` the market has a new next step then, one click away. The page never reloads by itself: every load counts as
 * use, so that would keep an unattended console signed in past its 30 minutes.
 */
export default function Until({ at, now, changesStage = false }: { at: number; now: number; changesStage?: boolean }) {
  const router = useRouter();
  const clock = useSyncExternalStore(subscribe, () => Math.floor(Date.now() / 1_000 / STEP) * STEP, () => now);
  const left = at - clock;
  return <>
    <time dateTime={new Date(at * 1_000).toISOString()} className="font-semibold text-ink">{left > 0 ? `in ${formatRemaining(left * 1_000)}` : 'now'}</time>
    {left <= 0 && changesStage ? <> <button type="button" className="font-semibold text-ink underline" onClick={() => router.refresh()}>Show the next step</button></> : null}
  </>;
}
