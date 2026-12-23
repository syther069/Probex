'use client';

import React, { useSyncExternalStore } from 'react';
import Link from 'next/link';
import { TriangleAlert, X } from '@/components/ui/icons';
import { usePathname } from 'next/navigation';
import type { ArcNetworkId } from '@/lib/arc-network';
import { useNetwork } from '@/components/network/NetworkProvider';
import { TESTNET_BANNER_TEXT, shouldShowTestnetBanner } from '@/lib/testnet-banner';

/** Only testnet shows the banner. Mainnet never does. */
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

export function TestnetBannerView({ onDismiss, compact, pill }: { onDismiss?: () => void; compact?: boolean; pill?: boolean }) {
  if (pill) {
    return (
      <div className="px-4 pt-4 sm:px-6 lg:px-8">
        <div role="status" className="mx-auto flex max-w-page items-center gap-2.5 rounded-full border border-warning/25 bg-warning/10 py-1.5 pl-4 pr-1.5 text-[13px] font-medium text-warning">
          <TriangleAlert aria-hidden className="h-4 w-4 shrink-0" strokeWidth={1.8} />
          <span className="min-w-0 flex-1">
            {TESTNET_BANNER_TEXT}{' '}
            <Link href="/guide" className="whitespace-nowrap underline underline-offset-2 hover:no-underline">Read the guide</Link>
          </span>
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss testnet notice"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-warning/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
            >
              <X aria-hidden className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    );
  }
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
export default function TestnetBanner({ pill = false }: { pill?: boolean }) {
  const pathname = usePathname() ?? '/';
  const dismissed = useSyncExternalStore(subscribeDismissed, readDismissed, () => false);
  const { network } = useNetwork();
  const visible = !dismissed && showTestnetBanner(network) && shouldShowTestnetBanner(pathname);
  const dismiss = () => {
    try { sessionStorage.setItem(DISMISS_KEY, '1'); } catch { /* storage blocked */ }
    window.dispatchEvent(new Event(DISMISS_EVENT));
  };
  if (!visible) return null;
  // Hidden by CSS on the first frame when <html data-network> is mainnet, before the provider reads the cookie.
  return <div data-only-network="testnet"><TestnetBannerView onDismiss={dismiss} compact={pathname === '/'} pill={pill} /></div>;
}
