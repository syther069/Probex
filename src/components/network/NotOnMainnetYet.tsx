'use client';

import Link from 'next/link';
import Button, { buttonClasses } from '@/components/ui/Button';
import type { NetworkId } from '@/lib/networks';

/** Shown in mainnet mode on pages that still read only Arc Testnet, so testnet numbers never look like real ones. */
export default function NotOnMainnetYet({ onSwitch }: { onSwitch?: (id: NetworkId) => void }) {
  return (
    <section aria-labelledby="not-on-mainnet" className="mx-auto max-w-xl px-6 py-24 text-center">
      <p className="text-[13px] font-medium uppercase tracking-wide text-ink-3">Arc mainnet</p>
      <h1 id="not-on-mainnet" className="mt-3 text-2xl font-semibold text-ink">This page is not on mainnet yet</h1>
      <p className="mt-4 text-ink-2">
        It shows Arc Testnet activity only, which uses test USDC. You can see and trade mainnet markets on the Markets page.
      </p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <Link href="/markets" className={buttonClasses('primary', 'md')}>See mainnet markets</Link>
        {onSwitch ? <Button variant="secondary" onClick={() => onSwitch('testnet')}>Go to testnet</Button> : null}
      </div>
    </section>
  );
}
