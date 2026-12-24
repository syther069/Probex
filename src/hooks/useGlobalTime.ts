'use client';

import { useSyncExternalStore } from 'react';

/**
 * Shared singleton clock to drive all countdown timers and relative time displays
 * across the application. Replaces dozens of individual setInterval instances
 * with a single synchronized tick listener.
 */
const globalListeners: Set<() => void> = new Set();
let globalInterval: ReturnType<typeof setInterval> | null = null;
let currentUnixSeconds = Math.floor(Date.now() / 1000);

function startGlobalClock() {
  if (globalInterval !== null) return;
  globalInterval = setInterval(() => {
    // Only tick when the tab is visible to conserve battery & CPU
    if (typeof document !== 'undefined' && document.hidden) return;

    currentUnixSeconds = Math.floor(Date.now() / 1000);
    globalListeners.forEach((callback) => callback());
  }, 1000);
}

function stopGlobalClockIfEmpty() {
  if (globalListeners.size === 0 && globalInterval !== null) {
    clearInterval(globalInterval);
    globalInterval = null;
  }
}

function subscribe(notify: () => void) {
  globalListeners.add(notify);
  // The stored time is stale when nothing was listening; React re-reads it right after subscribing.
  if (globalInterval === null) currentUnixSeconds = Math.floor(Date.now() / 1000);
  startGlobalClock();
  return () => {
    globalListeners.delete(notify);
    stopGlobalClockIfEmpty();
  };
}

/**
 * Current time in unix seconds, ticking once a second in the browser.
 * Pass the server's render time as `renderedAt` when the value reaches the HTML: the server and the browser's first
 * paint then show the same time, and the live clock takes over after that.
 */
export function useGlobalTime(renderedAt?: number): number {
  return useSyncExternalStore(subscribe, getNowUnix, () => renderedAt ?? Math.floor(Date.now() / 1000));
}

export function getNowUnix(): number {
  return currentUnixSeconds;
}
