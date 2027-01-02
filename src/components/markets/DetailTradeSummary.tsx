import { aiPicksYes } from '@/lib/market-insight';
import { Clock } from 'lucide-react';
import { priceDisplay, type Token } from '@/lib/market-display';

/**
 * Market detail trade box: the market's numbers, labeled by kind (rebuild plan Phase 2).
 *   - V2: the AMM price from live reserves ("Market price"). Before the reserves load it shows a loading state, never a
 *     fake 50%. What a trade pays is PayoutPreview's job.
 *   - V1: the parimutuel pool share mapped to YES/NO sides ("Pool share"); payouts are pool estimates.
 * The AI probability is never used here. Presentational and pure, so it can be render-tested.
 */
export type DetailPriceModel = {
  kind: 'v2-price' | 'v1-pool';
  status: 'ready' | 'loading' | 'empty';
  /** Market YES probability on a 0–1 scale (V2 price or V1 YES-side pool share), or null when unknown. */
  yesShare: number | null;
  display: { label: string; text: string } | null;
  /** The token the V1 follow side (and V2 "follow" trade) buys: the AI's pick. */
  followToken: Token;
  fadeToken: Token;
  payouts: Record<Token, string | null>;
  payoutNote: string;
  /** V2 price of one share, e.g. "62¢"; null for V1 or while loading. */
  tokenPrice: (token: Token) => string | null;
};

export function detailPriceModel(input: {
  isV2: boolean;
  prediction: string | null | undefined;
  /** V1 pools (raw 6-decimal USDC). Ignored for V2, whose indexed pools are liabilities, not prices. */
  followPoolRaw: bigint;
  fadePoolRaw: bigint;
  /** V2 YES probability from live reserves (0–1), or null before they load. */
  v2YesProbability: number | null;
  /** The V2 pool was read and holds nothing, so there is no price and nobody can trade. */
  v2Unfunded?: boolean;
}): DetailPriceModel {
  const followToken: Token = aiPicksYes(input.prediction) ? 'YES' : 'NO';
  const fadeToken: Token = followToken === 'YES' ? 'NO' : 'YES';
  const multiple = (x: number) => `${x.toFixed(2)}x`;

  if (input.isV2) {
    const p = input.v2YesProbability;
    const ready = p !== null && Number.isFinite(p) && p > 0 && p < 1;
    const price = (token: Token) => (ready ? (token === 'YES' ? p! : 1 - p!) : null);
    const cents = (token: Token) => {
      const v = price(token);
      return v === null ? null : `${token === 'YES' ? Math.round(v * 100) : 100 - Math.round((1 - v) * 100)}¢`;
    };
    return {
      kind: 'v2-price',
      status: ready ? 'ready' : input.v2Unfunded ? 'empty' : 'loading',
      yesShare: ready ? p : null,
      display: ready ? priceDisplay({ kind: 'v2-price', yesProbability: p! }) : null,
      followToken,
      fadeToken,
      // What a trade pays depends on its size: PayoutPreview asks the router. One divided by the price would be wrong.
      payouts: { YES: null, NO: null },
      payoutNote: 'A winning share pays 1 USDC',
      tokenPrice: cents,
    };
  }

  // V1: the follow pool backs the AI's pick.
  const yesPool = followToken === 'YES' ? input.followPoolRaw : input.fadePoolRaw;
  const noPool = followToken === 'YES' ? input.fadePoolRaw : input.followPoolRaw;
  const total = yesPool + noPool;
  const yesShare = total > 0n ? Number((yesPool * 10_000n) / total) / 10_000 : null;
  const est = (pool: bigint) => (pool > 0n ? multiple(Number((total * 10_000n) / pool) / 10_000) : null);
  return {
    kind: 'v1-pool',
    status: total > 0n ? 'ready' : 'empty',
    yesShare,
    display: yesShare !== null ? priceDisplay({ kind: 'v1-pool', yesShare }) : null,
    followToken,
    fadeToken,
    payouts: { YES: total > 0n ? est(yesPool) : null, NO: total > 0n ? est(noPool) : null },
    payoutNote: 'Pool estimate',
    tokenPrice: () => null,
  };
}

export function PriceBar({ model }: { model: DetailPriceModel }) {
  const label = model.kind === 'v2-price' ? 'Market price' : 'Pool share';
  const yes = model.yesShare;
  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-3 text-[13px]">
        <span className="font-medium text-ink-2">{label}</span>
        <span className="font-mono font-semibold text-ink tabular-nums tracking-tight">
          {model.display ? model.display.text : model.status === 'loading' ? 'Loading price…' : model.kind === 'v2-price' ? 'No price yet' : 'No stakes yet'}
        </span>
      </div>
      {yes !== null && (
        <div className="relative h-2 w-full overflow-hidden rounded-full" title={model.display ? `${model.display.label}: ${model.display.text}` : undefined}>
          <div className="absolute inset-0 rounded-full bg-yes transition-transform duration-300 ease-out-expo" style={{ transform: `translateX(calc(${(yes - 1) * 100}% - 2px))` }} />
          <div className="absolute inset-0 rounded-full bg-no transition-transform duration-300 ease-out-expo" style={{ transform: `translateX(calc(${yes * 100}% + 2px))` }} />
        </div>
      )}
    </div>
  );
}

/** V1 markets only: what the pool would pay now. */
export function PayoutCards({ model }: { model: DetailPriceModel }) {
  const empty = 'No stakes yet';
  const card = (token: Token, color: string, dot: string) => (
    <div className="rounded-2xl border border-rule bg-sunken/50 px-4 py-3">
      <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink-3">
        <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${dot}`} />If {token} wins
      </span>
      {model.payouts[token]
        ? <span className={`mt-1 block text-[22px] font-semibold leading-none tracking-[-0.02em] tabular-nums ${color}`}>{model.payouts[token]}</span>
        : <span className="mt-1.5 block text-[13px] text-ink-3">{empty}</span>}
    </div>
  );
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2.5">
        {card('YES', 'text-yes', 'bg-yes')}
        {card('NO', 'text-no', 'bg-no')}
      </div>
      <p className="text-[12px] text-ink-3">{model.payoutNote}.</p>
    </div>
  );
}

/** V2.1 markets only: when trading stops (the cutoff) or that it closed early. Nothing for V2 markets. */
export function TradingWindowNote({ status }: { status: { open: boolean; text: string } | null }) {
  if (!status) return null;
  return (
    <p className={`flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-[13px] ${status.open ? 'bg-sunken/60 text-ink-2' : 'border border-warning/40 bg-warning/10 text-warning'}`}>
      <Clock aria-hidden size={15} className="shrink-0" />
      <span>{status.text}</span>
    </p>
  );
}
