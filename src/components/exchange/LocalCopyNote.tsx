'use client';

import { useNetwork } from '@/components/network/NetworkProvider';
import { TriangleAlert } from '@/components/ui/icons';

/** On every page while mainnet is a private chain on this computer (lib/exchange/local.ts). Cannot be dismissed. */
export default function LocalCopyNote() {
  const { network, config, ready } = useNetwork();
  if (!ready || network !== 'mainnet' || !config.local) return null;
  return (
    <div className="px-4 pt-4 sm:px-6 lg:px-8">
      <p role="note" className="mx-auto flex max-w-page items-center gap-2.5 rounded-2xl border border-warning/25 bg-warning/10 px-4 py-2 text-[13px] font-medium text-warning">
        <TriangleAlert aria-hidden className="h-4 w-4 shrink-0" strokeWidth={1.8} />
        <span>Local copy of Arc mainnet with test data. These markets, orders and USDC exist only on this computer.</span>
      </p>
    </div>
  );
}
