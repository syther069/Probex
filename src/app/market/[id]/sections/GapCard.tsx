import { Info } from 'lucide-react';
import NumberRoll from '@/components/ui/NumberRoll';
import Tooltip from '@/components/ui/Tooltip';
import { cx } from '@/components/ui/cx';
import type { ScalePriceKind } from '@/lib/market-scale';

const valid = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const pct = (v: number) => Math.round(v * 100);
const asPct = (n: number) => `${Math.round(n)}%`;

/** The sentence under the scale: how far the AI is from the market, in which direction, and why it matters. */
export function gapSentence(ai: number | null, market: number | null, kind: ScalePriceKind): { lead: string; rest: string } | null {
  if (!valid(ai) || !valid(market)) return null;
  const gap = pct(ai) - pct(market);
  const noun = kind === 'pool' ? 'the pool' : 'the market';
  if (gap === 0) return { lead: 'Level.', rest: ` The AI and ${noun} agree on the chance of YES.` };
  const side = gap > 0 ? 'YES' : 'NO';
  return {
    lead: `${Math.abs(gap)} pts apart.`,
    rest: ` The AI is more confident in ${side} than ${noun}. A gap is a reason to look closer, not proof the market is wrong.`,
  };
}

function Figure({ label, value, tone, hint }: { label: string; value: number | null; tone: 'ink' | 'ai' | 'x'; hint?: string }) {
  const color = tone === 'ai' ? 'text-ai' : tone === 'x' ? 'text-info' : 'text-ink';
  return (
    <div className="min-w-0">
      <p className={cx('flex items-center gap-1 text-xs', tone === 'ink' ? 'text-ink-3' : color)}>
        {label}
        {hint && (
          <Tooltip label={hint}>
            <Info aria-hidden size={12} className="text-ink-3" />
            <span className="sr-only">What is this?</span>
          </Tooltip>
        )}
      </p>
      <NumberRoll value={valid(value) ? value * 100 : null} format={asPct} className={cx('mt-0.5 block font-mono text-[28px] font-semibold leading-none tracking-[-0.02em] sm:text-[32px]', color)} />
    </div>
  );
}

/**
 * The hero of the market page: market, AI and X as big numbers and as markers on one 0–100% line, with the
 * AI-to-market gap shaded in gold. Markers slide in from 0; every number is also text.
 */
export default function GapCard({
  price, priceKind, ai, xLean, showX, marketOnly = false, ended = false,
}: {
  price: number | null;
  priceKind: ScalePriceKind;
  ai: number | null;
  xLean: number | null;
  /** X Intent markets show an X column even before an X reading exists (as a dash). */
  showX: boolean;
  /** Mainnet: there is no forecast to compare with, so only the price is shown. */
  marketOnly?: boolean;
  /** Trading is over, so a missing price is not one that still comes. */
  ended?: boolean;
}) {
  const p = valid(price) ? price : null;
  const a = valid(ai) ? ai : null;
  const x = valid(xLean) ? xLean : null;
  const sentence = gapSentence(a, p, priceKind);
  const bandFrom = a !== null && p !== null ? Math.min(pct(a), pct(p)) : null;
  const bandTo = a !== null && p !== null ? Math.max(pct(a), pct(p)) : null;

  return (
    <section aria-label={marketOnly ? 'Market price' : 'Market, AI and X'} className="rounded-xl border border-rule bg-panel p-5 sm:p-6">
      <div className={cx('grid gap-4', showX ? 'grid-cols-3' : marketOnly ? 'grid-cols-1' : 'grid-cols-2')}>
        <Figure label={priceKind === 'pool' ? 'Pool says' : 'Market says'} value={p} tone="ink"
          hint={priceKind === 'pool' ? 'Share of stakes on YES. Not a probability.' : 'The cost of one YES share. A winning share pays 1.'} />
        {!marketOnly && <Figure label="AI says" value={a} tone="ai" hint="The Probex agents' median chance of YES." />}
        {showX && <Figure label="X leans" value={x} tone="x" hint="Share of relevant posts on X expecting YES. Not a forecast." />}
      </div>

      <div className="relative mt-6 mb-4 h-2 rounded-full bg-sunken" aria-hidden>
        {bandFrom !== null && bandTo !== null && bandTo > bandFrom && (
          <span className="anim-grow absolute inset-y-0 rounded-full bg-ai/30" style={{ left: `${bandFrom}%`, width: `${bandTo - bandFrom}%`, animationDelay: '300ms' }} />
        )}
        {p !== null && <span data-marker="market" className="anim-slide absolute -top-[6px] h-5 w-1 -translate-x-1/2 rounded-full bg-ink ring-2 ring-panel" style={{ left: `${pct(p)}%` }} />}
        {a !== null && <span data-marker="ai" className="anim-slide absolute -top-[6px] h-5 w-1 -translate-x-1/2 rounded-full bg-ai ring-2 ring-panel" style={{ left: `${pct(a)}%`, animationDelay: '80ms' }} />}
        {x !== null && <span data-marker="x" className="anim-slide absolute -top-[6px] h-5 w-1 -translate-x-1/2 rounded-full bg-info ring-2 ring-panel" style={{ left: `${pct(x)}%`, animationDelay: '160ms' }} />}
      </div>
      <div className="flex justify-between font-mono text-[11px] text-ink-3 num" aria-hidden><span>0%</span><span>50%</span><span>100%</span></div>

      <p className="mt-4 max-w-reading text-[15px] leading-relaxed">
        {sentence
          ? <><strong className="font-semibold text-ai">{sentence.lead}</strong><span className="text-ink-2">{sentence.rest}</span></>
          : <span className="text-ink-2">{marketOnly ? (p === null ? ended ? 'Trading has ended, so there is no price any more.' : 'No price yet. A price needs orders that wait on both sides.' : 'The middle of the best waiting orders for YES and NO.') : a === null ? 'No Probex forecast for this market yet.' : 'The market price is loading.'}</span>}
      </p>
      <p className="mt-2 text-xs text-ink-3">
        {marketOnly ? 'A price is the chance of YES that people pay for.' : 'Each number is the chance of YES.'}{showX ? ' X is the share of relevant posts expecting YES, not a forecast.' : ''}
        {showX && x === null ? ' No X reading for this market yet.' : ''}
      </p>
    </section>
  );
}
