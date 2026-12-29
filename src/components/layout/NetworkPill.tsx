'use client';

import { useEffect, useRef, useState } from 'react';
import { cx } from '@/components/ui/cx';
import { useNetwork } from '@/components/network/NetworkProvider';
import { useNetworkSwitch } from '@/components/network/NetworkSwitchHost';
import { getNetwork, NETWORK_IDS, type NetworkId } from '@/lib/networks';
import { buildNetwork, networkSwitchOn } from '@/lib/network-selection';

function badge(id: NetworkId): string | null {
  if (id === 'testnet') return null;
  if (getNetwork(id).local) return 'Test data';
  return getNetwork(id).status === 'live' ? 'Real USDC' : 'Prelaunch';
}

/** The network switch in the header: amber dot on testnet, blue on mainnet. */
export function NetworkPillView({ network, open, onToggle, onChoose, className }: {
  network: NetworkId;
  open: boolean;
  onToggle: () => void;
  onChoose: (id: NetworkId) => void;
  className?: string;
}) {
  const testnet = network === 'testnet';
  const label = badge(network);
  return (
    <span className={cx('relative inline-flex', className)}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-label={`Network: ${getNetwork(network).name}${label ? ` (${label})` : ''}. Change network`}
        aria-expanded={open}
        onClick={onToggle}
        title={testnet ? 'Test USDC only. It has no real value.' : undefined}
        className="inline-flex h-8 items-center gap-2 rounded-full border border-rule px-3 text-[13px] text-ink-2 transition-colors hover:bg-sunken hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
      >
        <span aria-hidden className={cx('h-1.5 w-1.5 rounded-full', testnet ? 'bg-warning' : 'bg-info')} />
        {getNetwork(network).name}
        {label && <span className="rounded-full bg-sunken px-1.5 py-0.5 text-[11px] text-ink-3">{label}</span>}
      </button>
      {open && (
        <span role="menu" aria-label="Choose network" className="absolute right-0 top-10 z-40 flex min-w-[180px] flex-col rounded-lg border border-rule bg-panel p-1 shadow-card">
          {NETWORK_IDS.map((id) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={id === network}
              onClick={() => onChoose(id)}
              className="flex items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-[13px] text-ink hover:bg-sunken"
            >
              {getNetwork(id).name}
              {badge(id) && <span className="text-[11px] text-ink-3">{badge(id)}</span>}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

/** Switch off: a plain label of the build network, as before the switch existed. */
function NetworkLabel({ network, className }: { network: NetworkId; className?: string }) {
  const testnet = network === 'testnet';
  return (
    <span
      className={cx('inline-flex h-8 items-center gap-2 rounded-full border border-rule px-3 text-[13px] text-ink-2', className)}
      title={testnet ? 'Test USDC only. It has no real value.' : undefined}
    >
      <span aria-hidden className={cx('h-1.5 w-1.5 rounded-full', testnet ? 'bg-warning' : 'bg-success')} />
      {getNetwork(network).name}
    </span>
  );
}

export default function NetworkPill({ className }: { className?: string }) {
  if (!networkSwitchOn()) return <NetworkLabel network={buildNetwork()} className={className} />;
  return <NetworkMenu className={className} />;
}

function NetworkMenu({ className }: { className?: string }) {
  const { network, ready } = useNetwork();
  const switchTo = useNetworkSwitch();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  // The server does not know the network of the visitor. It sends both, and globals.css shows the one of <html data-network>,
  // which is set before the first picture.
  if (!ready) {
    return (
      <span className={cx('inline-flex', className)}>
        {NETWORK_IDS.map((id) => (
          <span key={id} data-only-network={id} className="inline-flex"><NetworkPillView network={id} open={false} onToggle={() => {}} onChoose={() => {}} /></span>
        ))}
      </span>
    );
  }
  return (
    <span ref={ref} className={cx('inline-flex', className)}>
      <NetworkPillView
        network={network}
        open={open}
        onToggle={() => setOpen((o) => !o)}
        onChoose={(id) => {
          setOpen(false);
          if (id !== network) switchTo(id);
        }}
      />
    </span>
  );
}
