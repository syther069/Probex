import Link from 'next/link';
import AiValue from '@/components/ui/AiValue';
import Chip from '@/components/ui/Chip';
import { buttonClasses } from '@/components/ui/Button';
import { activeArcNetwork, activeArcNetworkId } from '@/lib/arc-network';
import type { LandingMarket } from './marketSummary';

function HeroMarket({ market }: { market: LandingMarket }) {
  return (
    <article aria-label="A live market" className="rounded-2xl border border-rule bg-panel p-5 shadow-card dark:shadow-none sm:p-6">
      <div className="flex items-center justify-between gap-3 text-xs text-ink-3">
        <Chip>{market.category}</Chip>
        <span>Closes {market.closes}</span>
      </div>
      <h2 className="mt-4 break-words text-xl font-semibold leading-snug text-ink">
        <Link href={market.href} className="rounded-md hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta">
          {market.question}
        </Link>
      </h2>
      <div className="mt-6 border-t border-rule pt-5">
        {market.aiYes === null ? (
          <p className="text-sm text-ink-2">No AI forecast for this market yet.</p>
        ) : (
          <>
            <p className="text-sm text-ink-2">AI forecast</p>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <AiValue value={market.aiYes} size="lg" />
              <span className="text-sm text-ai">chance of YES</span>
            </div>
            {market.agreement && <p className="mt-1 text-sm text-ink-3">{market.agreement}</p>}
          </>
        )}
      </div>
      <div className="mt-6 grid grid-cols-2 gap-3">
        <Link href={market.href} className={buttonClasses('yes', 'lg')}>Buy YES</Link>
        <Link href={market.href} className={buttonClasses('no', 'lg')}>Buy NO</Link>
      </div>
    </article>
  );
}

export default function Hero({ market }: { market: LandingMarket | null }) {
  const testnet = activeArcNetworkId === 'testnet';
  return (
    <section aria-labelledby="hero-heading" className="grid items-center gap-8 py-8 sm:gap-10 sm:py-16 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:gap-16 lg:py-24">
      <div className="max-w-[38rem]">
        <h1 id="hero-heading" className="text-balance text-[34px] font-semibold leading-[1.08] tracking-[-0.02em] text-ink sm:text-[56px]">
          Every market comes with an AI forecast. Trade with it, or against it.
        </h1>
        <p className="mt-4 max-w-[34rem] text-base leading-relaxed sm:mt-6 sm:text-lg text-ink-2">
          Buy YES or NO on clear questions with a fixed close and a named source. Built on Arc
          {testnet ? ', with test USDC while Probex is on testnet.' : `, settled in USDC on ${activeArcNetwork.name}.`}
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-3 sm:mt-8">
          <Link href="/markets" className={buttonClasses('primary', 'lg')}>Open markets</Link>
          <Link href="#how-it-works" className={buttonClasses('secondary', 'lg')}>How it works</Link>
        </div>
      </div>
      {market ? (
        <HeroMarket market={market} />
      ) : (
        <div className="rounded-2xl border border-dashed border-rule-strong p-6 text-sm text-ink-2">
          Live markets are loading slowly right now. <Link href="/markets" className="font-medium text-ink underline underline-offset-2">See all markets</Link>.
        </div>
      )}
    </section>
  );
}
