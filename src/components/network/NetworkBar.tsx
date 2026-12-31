'use client';

import type { MouseEvent } from 'react';
import { usePathname } from 'next/navigation';
import { ArrowLeftRight } from 'lucide-react';
import { cx } from '@/components/ui/cx';
import { networkSwitchOn } from '@/lib/network-selection';
import { switchUrl } from '@/lib/network-switch-steps';
import { getNetwork, NETWORK_IDS, pagesOpen, type NetworkId } from '@/lib/networks';
import { useNetwork } from './NetworkProvider';
import { useNetworkSwitch } from './NetworkSwitchHost';

const other = (id: NetworkId): NetworkId => (id === 'mainnet' ? 'testnet' : 'mainnet');

function words(id: NetworkId): { name: string; money: string } {
  if (id === 'testnet') return { name: 'Arc Testnet', money: 'Test USDC' };
  const config = getNetwork(id);
  if (config.local) return { name: 'Copy of Arc mainnet', money: 'Test USDC' };
  return { name: 'Arc mainnet', money: pagesOpen(config) ? 'Real USDC' : 'Not open yet' };
}

export function NetworkBarView({ network, pathname, onSwitch }: { network: NetworkId; pathname: string; onSwitch: (id: NetworkId) => void }) {
  const real = network === 'mainnet';
  const { name, money } = words(network);
  const target = other(network);
  const click = (event: MouseEvent) => {
    // A new tab opens the link itself.
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    onSwitch(target);
  };
  return (
    <div role="region" aria-label="Network" className={cx('flex h-9 items-center border-b text-[13px]', real ? 'border-transparent bg-cta text-on-cta' : 'border-rule bg-sunken text-ink')}>
      <div className="mx-auto flex w-full max-w-page items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        <p className="flex min-w-0 items-center gap-2 whitespace-nowrap">
          <span aria-hidden className={cx('h-2 w-2 shrink-0 rounded-full', real ? 'bg-current' : 'bg-warning')} />
          <strong className="font-semibold">{money}</strong>
          <span className={cx('max-[374px]:hidden', real ? 'opacity-80' : 'text-ink-2')}>{name}</span>
        </p>
        <a
          href={switchUrl({ pathname, search: '', hash: '' }, target)}
          rel="nofollow"
          onClick={click}
          className={cx('inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-3 font-semibold transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1',
            real ? 'bg-on-cta text-cta focus-visible:ring-on-cta focus-visible:ring-offset-cta' : 'bg-cta text-on-cta focus-visible:ring-cta focus-visible:ring-offset-sunken')}
        >
          <ArrowLeftRight aria-hidden className="h-3.5 w-3.5" />
          Switch to {target}
        </a>
      </div>
    </div>
  );
}

/**
 * On top of every page while the site has two networks, and always in view: which money this is, and one click to the other. The
 * server does not know the network of the visitor. It sends both, and globals.css shows the one of <html data-network>, which is
 * set before the first picture. What sticks to the top of a page starts below it (`--net-bar`).
 */
export default function NetworkBar() {
  const pathname = usePathname() ?? '/';
  const { network, ready } = useNetwork();
  const onSwitch = useNetworkSwitch();
  if (!networkSwitchOn()) return null;
  return (
    <div className="sticky top-0 z-[55]">
      {(ready ? [network] : NETWORK_IDS).map((id) => (
        <div key={id} data-only-network={id}><NetworkBarView network={id} pathname={pathname} onSwitch={onSwitch} /></div>
      ))}
    </div>
  );
}
