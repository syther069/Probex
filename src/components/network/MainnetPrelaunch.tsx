'use client';

import Button from '@/components/ui/Button';
import type { NetworkId } from '@/lib/networks';

/** Shown on app pages while Arc mainnet is in prelaunch (mainnet plan 5.2 and 7). */
export default function MainnetPrelaunch({ onSwitch }: { onSwitch?: (id: NetworkId) => void }) {
  return (
    <section aria-labelledby="mainnet-prelaunch" className="mx-auto max-w-xl px-6 py-24 text-center">
      <p className="text-[13px] font-medium uppercase tracking-wide text-ink-3">Arc mainnet</p>
      <h1 id="mainnet-prelaunch" className="mt-3 text-2xl font-semibold text-ink">
        Probex on Arc mainnet is launching after audit
      </h1>
      <p className="mt-4 text-ink-2">
        Trading with real USDC opens once the new contracts pass an independent audit. Until then, every market runs
        on Arc Testnet with test USDC, which has no real value.
      </p>
      {onSwitch ? (
        <div className="mt-8 flex justify-center">
          <Button onClick={() => onSwitch('testnet')}>Go to testnet</Button>
        </div>
      ) : null}
    </section>
  );
}
