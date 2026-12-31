import SiteLink from '@/components/ui/SiteLink';

/** For a wallet that cannot pay for the smallest buy: where USDC on Arc mainnet comes from. */
export default function NoUsdcHint({ usdc, least, local }: { usdc: bigint; least: bigint; local: boolean }) {
  if (local || usdc >= least) return null;
  return (
    <p className="text-xs leading-relaxed text-ink-2">
      To buy, your wallet needs USDC on Arc mainnet. <SiteLink href="/docs/usdc#real-usdc-on-arc-mainnet" className="font-medium text-ink underline underline-offset-2">How to get it</SiteLink>
    </p>
  );
}
