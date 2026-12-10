import Link from 'next/link';
import AiValue from '@/components/ui/AiValue';
import type { LandingMarket } from './marketSummary';

export default function LiveMarketsStrip({ markets }: { markets: LandingMarket[] }) {
  if (markets.length === 0) return null;
  return (
    <section aria-labelledby="live-heading" className="border-t border-rule py-12 sm:py-16">
      <div className="flex items-baseline justify-between gap-4">
        <h2 id="live-heading" className="text-2xl font-semibold tracking-tight text-ink">Open now</h2>
        <Link href="/markets" className="text-sm font-medium text-ink-2 underline-offset-4 hover:text-ink hover:underline">All markets</Link>
      </div>
      <ul className="-mx-4 mt-6 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-2 sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:px-0 lg:grid-cols-3">
        {markets.map((m) => (
          <li key={m.id} className="w-[78%] shrink-0 snap-start sm:w-auto">
            <Link
              href={m.href}
              className="flex h-full flex-col justify-between gap-4 rounded-xl border border-rule bg-panel p-4 transition-colors duration-150 hover:border-rule-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
            >
              <span className="line-clamp-3 break-words text-[15px] font-medium leading-snug text-ink">{m.question}</span>
              <span className="flex items-end justify-between gap-3 text-xs text-ink-3">
                <span>{m.category}<br />Closes {m.closes}</span>
                {m.aiYes === null ? <span>No AI forecast</span> : <AiValue value={m.aiYes} label="AI" size="sm" />}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
