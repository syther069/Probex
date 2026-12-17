'use client';

import React, { useSyncExternalStore } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { activeArcNetworkId, type ArcNetworkId } from '@/lib/arc-network';
import { TESTNET_BANNER_TEXT, shouldShowTestnetBanner } from '@/lib/testnet-banner';

/** Only testnet builds show the banner. Mainnet never does. */
export function showTestnetBanner(networkId: ArcNetworkId): boolean {
  return networkId === 'testnet';
}

const DISMISS_KEY = 'probex-testnet-banner-dismissed';
const DISMISS_EVENT = 'probex:testnet-banner-dismissed';

function readDismissed() {
  try { return sessionStorage.getItem(DISMISS_KEY) === '1'; } catch { return false; }
}
function subscribeDismissed(notify: () => void) {
  window.addEventListener(DISMISS_EVENT, notify);
  return () => window.removeEventListener(DISMISS_EVENT, notify);
}

export function TestnetBannerView({ onDismiss, compact }: { onDismiss?: () => void; compact?: boolean }) {
  return (
    <div role="status" className="relative w-full border-b border-rule bg-sunken px-10 py-2 text-center text-xs leading-5 text-ink-2">
      <span aria-hidden className="mr-2 inline-block h-1.5 w-1.5 translate-y-[-1px] rounded-full bg-warning" />
      {compact ? 'Arc Testnet · Test USDC has no real value.' : TESTNET_BANNER_TEXT}{' '}
      <Link href="/guide" className="whitespace-nowrap text-ink underline underline-offset-2 hover:text-ink-2">{compact ? 'Guide' : 'Read the guide'}</Link>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss testnet notice"
          className="absolute right-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-ink-3 hover:bg-panel hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
        >
          <X aria-hidden className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

/** The banner scrolls away with the page; the sticky site header needs no offset. */
export default function TestnetBanner() {
  const pathname = usePathname() ?? '/';
  const dismissed = useSyncExternalStore(subscribeDismissed, readDismissed, () => false);
  const visible = !dismissed && showTestnetBanner(activeArcNetworkId) && shouldShowTestnetBanner(pathname);
  const dismiss = () => {
    try { sessionStorage.setItem(DISMISS_KEY, '1'); } catch { /* storage blocked */ }
    window.dispatchEvent(new Event(DISMISS_EVENT));
  };
  if (!visible) return null;
  return <TestnetBannerView onDismiss={dismiss} compact={pathname === '/'} />;
}
