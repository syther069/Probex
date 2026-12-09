'use client';

import React, { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { activeArcNetworkId, type ArcNetworkId } from '@/lib/arc-network';
import { TESTNET_BANNER_TEXT, shouldShowTestnetBanner } from '@/lib/testnet-banner';

/** Only testnet builds show the banner. Mainnet never does. */
export function showTestnetBanner(networkId: ArcNetworkId): boolean {
  return networkId === 'testnet';
}

export function TestnetBannerView() {
  return (
    <div role="status" className="w-full border-b border-rule bg-sunken px-4 py-2 text-center text-xs leading-5 text-ink-2">
      <span aria-hidden className="mr-2 inline-block h-1.5 w-1.5 translate-y-[-1px] rounded-full bg-warning" />
      {TESTNET_BANNER_TEXT}
    </div>
  );
}

/**
 * The banner scrolls away with the page. The app header is sticky and needs nothing; the docs header is fixed and docks
 * under whatever part of the banner is still visible, through --banner-offset (0px when hidden or scrolled off).
 */
export default function TestnetBanner() {
  const pathname = usePathname() ?? '/';
  const visible = showTestnetBanner(activeArcNetworkId) && shouldShowTestnetBanner(pathname);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = document.documentElement;
    const node = ref.current;
    if (!visible || !node) {
      root.style.removeProperty('--banner-offset');
      return;
    }
    let frame = 0;
    const update = () => {
      frame = 0;
      const offset = Math.max(0, node.offsetHeight - window.scrollY);
      root.style.setProperty('--banner-offset', `${offset}px`);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
      root.style.removeProperty('--banner-offset');
    };
  }, [visible]);

  if (!visible) return null;
  return <div ref={ref}><TestnetBannerView /></div>;
}
