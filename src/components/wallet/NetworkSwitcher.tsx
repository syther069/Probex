'use client';

import React, { useState } from 'react';
import { X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useWallet } from '@/hooks/useWallet';
import Button from '@/components/ui/Button';
import { useNetwork } from '@/components/network/NetworkProvider';
import { useWalletNetwork } from '@/components/network/TradeNetwork';
import { networkSwitchOn } from '@/lib/network-selection';
import { pagesOpen } from '@/lib/networks';

export default function NetworkSwitcher() {
  const pathname = usePathname();
  const { mounted, isWrongNetwork, switchChain } = useWallet();
  const [dismissed, setDismissed] = useState(false);
  const { config } = useNetwork();
  const { chain } = useWalletNetwork();

  // Nothing can be signed on a network in prelaunch, so a wallet on another chain does not matter there.
  if (pathname.startsWith('/docs') || (networkSwitchOn() && !pagesOpen(config)) || !mounted || !isWrongNetwork || dismissed) {
    return null;
  }

  return (
    <div role="alert" className="flex w-full items-center gap-3 border-b border-rule bg-sunken px-4 py-2.5 text-sm">
      <div className="mx-auto flex flex-1 flex-wrap items-center justify-center gap-x-4 gap-y-2">
        <span className="text-ink">
          <span aria-hidden className="mr-2 inline-block h-1.5 w-1.5 translate-y-[-1px] rounded-full bg-warning" />
          Your wallet is on another network. Switch to {chain.name} to trade.
        </span>
        <Button size="sm" onClick={() => switchChain({ chainId: chain.id })}>Switch network</Button>
      </div>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => setDismissed(true)}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-panel hover:text-ink"
      >
        <X aria-hidden className="h-4 w-4" />
      </button>
    </div>
  );
}
