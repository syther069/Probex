import { cx } from '@/components/ui/cx';
import { gapNote, type ScalePriceKind } from '@/lib/market-scale';

const valid = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const pct = (v: number) => Math.round(v * 100);

export interface MarketScaleProps {
  /** Market YES price (V2, from live reserves) or YES pool share (V1), 0–1; null while unknown. */
  price: number | null;
  priceKind: ScalePriceKind;
  /** Real Probex AI forecast, 0–1, or null. */
  ai: number | null;
  /** X Intents only: share of X posts expecting YES, 0–1. */
  xLean: number | null;
  /** Mainnet has no forecasts, so none is missing there. */
  priceOnly?: boolean;
  className?: string;
}

function Marker({ kind, value, className }: { kind: 'market' | 'ai' | 'x'; value: number; className: string }) {
  return (
    <span
      data-marker={kind}
      className={cx('absolute -top-[5px] h-4 w-1 -translate-x-1/2 rounded-full ring-2 ring-panel', className)}
      style={{ left: `${pct(value)}%` }}
    />
  );
}

/**
 * The market number, the AI forecast and the X lean on one 0–100% line, with every number also printed as text
 * (markers overlap when values are close, and colour alone is not a label).
 */
export function MarketScale({ price, priceKind, ai, xLean, priceOnly = false, className }: MarketScaleProps) {
  const p = valid(price) ? price : null;
  const a = valid(ai) ? ai : null;
  const x = valid(xLean) ? xLean : null;
  const marketWord = priceKind === 'pool' ? 'Pool' : 'Market';
  const note = gapNote(a, p, priceKind);

  return (
    <div className={cx('min-w-0', className)}>
      <p className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-ink-2" title={priceKind === 'pool' ? 'Share of stakes on YES, not a probability' : 'Cost of one YES share'}>
          {marketWord} <span className="font-mono font-medium text-ink num">{p !== null ? `${pct(p)}%` : '—'}</span>
        </span>
        {a !== null && (
          <span className="text-ai">AI <span className="font-mono font-medium num">{pct(a)}%</span></span>
        )}
        {x !== null && (
          <span className="text-info" title="Share of X posts expecting YES">X <span className="font-mono font-medium num">{pct(x)}%</span></span>
        )}
      </p>
      <div className="relative mt-2.5 mb-1.5 h-1.5 rounded-full bg-sunken" aria-hidden>
        {p !== null && <Marker kind="market" value={p} className="bg-ink" />}
        {a !== null && <Marker kind="ai" value={a} className="bg-ai" />}
        {x !== null && <Marker kind="x" value={x} className="bg-info" />}
      </div>
      <p className="text-xs text-ink-3">{priceOnly ? (p === null ? 'No price yet' : 'Between the best waiting orders') : a === null ? 'No Probex forecast' : note ?? 'Price loading'}</p>
    </div>
  );
}
