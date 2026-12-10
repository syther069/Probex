import Link from 'next/link';
import AiValue from '@/components/ui/AiValue';
import type { LandingMarket } from './marketSummary';

export default function AiVsPrice({ markets }: { markets: LandingMarket[] }) {
  const withAi = markets.filter((m) => m.aiYes !== null).slice(0, 3);
  return (
    <section aria-labelledby="ai-heading" className="grid gap-10 border-t border-rule py-12 sm:py-16 lg:grid-cols-2 lg:gap-16">
      <div className="max-w-reading">
        <h2 id="ai-heading" className="text-2xl font-semibold tracking-tight text-ink">The AI sits next to the price</h2>
        <div className="mt-4 space-y-4 text-[15px] leading-relaxed text-ink-2">
          <p>
            Several AI agents read each question and its sources and give a chance of YES. Some of them use xAI&apos;s Grok.
            Probex shows the middle of their answers and how many agree. Forecasts are shown in gold everywhere, so you
            never mistake one for a price.
          </p>
          <p>
            The price comes from traders, not from the AI. A forecast is one input you can check, argue with or ignore.
            It can be wrong, and it is not financial advice.
          </p>
        </div>
      </div>
      {withAi.length > 0 && (
        <ul aria-label="Current AI forecasts" className="self-start rounded-2xl border border-rule bg-panel">
          {withAi.map((m) => (
            <li key={m.id} className="border-b border-rule p-5 last:border-b-0">
              <Link href={m.href} className="line-clamp-2 break-words text-[15px] font-medium text-ink hover:underline">{m.question}</Link>
              <div className="mt-3 flex items-center gap-3">
                <div aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-sunken">
                  <div className="h-full rounded-full bg-ai" style={{ width: `${Math.round((m.aiYes ?? 0) * 100)}%` }} />
                </div>
                <AiValue value={m.aiYes} size="sm" />
              </div>
              <p className="mt-2 text-xs text-ink-3">
                {m.agreement ? `${m.agreement}. ` : ''}The live price is on the market page.
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
