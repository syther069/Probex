import { activeArcNetwork, activeArcNetworkId } from '@/lib/arc-network';
import { cx } from '@/components/ui/cx';

/** The network this build trades on. Amber dot on testnet, green on mainnet. */
export default function NetworkPill({ className }: { className?: string }) {
  const testnet = activeArcNetworkId === 'testnet';
  return (
    <span
      className={cx('inline-flex h-8 items-center gap-2 rounded-full border border-rule px-3 text-[13px] text-ink-2', className)}
      title={testnet ? 'Test USDC only. It has no real value.' : undefined}
    >
      <span aria-hidden className={cx('h-1.5 w-1.5 rounded-full', testnet ? 'bg-warning' : 'bg-success')} />
      {activeArcNetwork.name}
    </span>
  );
}
