import { cx } from '@/components/ui/cx';
import { getNetwork } from '@/lib/networks';
import { buildNetwork, networkSwitchOn } from '@/lib/network-selection';

/** The name of the network in the header of a site that has only one. With two networks the bar on top says it (NetworkBar). */
export default function NetworkPill({ className }: { className?: string }) {
  if (networkSwitchOn()) return null;
  const network = buildNetwork();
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
