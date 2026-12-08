'use client';

import React, { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { arcChain } from '@/lib/contracts';
import { TESTNET_BANNER_TEXT, shouldShowTestnetBanner } from '@/lib/testnet-banner';

export function TestnetBannerView() {
  return (
    <div role="status" className="w-full border-b border-[#403947] bg-[#1d1722] px-4 py-2 text-center text-xs leading-5 text-[#d9c7ea]">
      {TESTNET_BANNER_TEXT}
    </div>
  );
}

/**
 * The banner scrolls away with the page. The fixed header docks under whatever part of it is still visible, through
 * the --banner-offset CSS variable (0px when the banner is hidden or scrolled off).
 */
export default function TestnetBanner() {
  const pathname = usePathname() ?? '/';
  const visible = arcChain.testnet && shouldShowTestnetBanner(pathname);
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
