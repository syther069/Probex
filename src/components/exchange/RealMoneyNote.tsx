import type { LimitsNow } from '@/lib/exchange/limits';
import { MAINNET_LIMITS_USDC } from '@/lib/networks';
import SiteLink from '@/components/ui/SiteLink';

/** Beside every place where somebody can trade on mainnet. The limits from the start stand in while the ones of now are not read. */
export default function RealMoneyNote({ limits, local }: { limits: LimitsNow | null; local: boolean }) {
  const whole = (raw: bigint) => Number(raw / 10_000n) / 100;
  const { order, market, total } = limits ? { order: whole(limits.order), market: whole(limits.market), total: whole(limits.total) } : MAINNET_LIMITS_USDC;
  return (
    <p className="text-xs leading-relaxed text-ink-2">
      {local ? 'This copy uses test USDC. ' : <strong className="font-semibold text-ink">This is real USDC, and you can lose all of it. </strong>}
      The contract is new and no outside firm has audited it. So its limits are low: {order} USDC for one order, {market} USDC in this market and {total} USDC in all markets.{' '}
      <SiteLink href="/docs/arc-mainnet" className="underline underline-offset-2 hover:text-ink">Read more</SiteLink>
    </p>
  );
}
