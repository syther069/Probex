import { aiPicksYes } from '@/lib/market-insight';
import { priceDisplay, type Token } from '@/lib/market-display';

/**
 * Market detail trade box: the market's numbers, labeled by kind (rebuild plan Phase 2).
 *   - V2: the AMM price from live reserves ("Market price"); a winning share pays 1 USDC. Before the reserves load it
 *     shows a loading state, never a fake 50% / 2.00x.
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
      status: ready ? 'ready' : 'loading',
      yesShare: ready ? p : null,
      display: ready ? priceDisplay({ kind: 'v2-price', yesProbability: p! }) : null,
      followToken,
      fadeToken,
      payouts: { YES: ready ? multiple(1 / p!) : null, NO: ready ? multiple(1 / (1 - p!)) : null },
      payoutNote: 'Pays 1 USDC per winning share',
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
    <div className="space-y-2 font-mono">
      <div className="flex items-center justify-between text-xs font-semibold">
        <span className="text-[#B0ABB5] font-sans uppercase tracking-wider">{label}</span>
        <span className="text-[#F1EEF4] tabular-nums tracking-tight">
          {model.display ? model.display.text : model.status === 'loading' ? 'Loading price…' : 'No stakes yet'}
        </span>
      </div>
      {yes !== null && (
        <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#131313] flex border border-[#403947]/60"
          title={model.display ? `${model.display.label}: ${model.display.text}` : undefined}>
          <div className="bg-[#4FDBC8] transition-all duration-250 rounded-l-full" style={{ width: `${yes * 100}%` }} />
          <div className="bg-[#F3A6C8] transition-all duration-250 rounded-r-full" style={{ width: `${(1 - yes) * 100}%` }} />
        </div>
      )}
    </div>
  );
}

export function PayoutCards({ model }: { model: DetailPriceModel }) {
  const empty = model.status === 'loading' ? 'Loading…' : 'No stakes yet';
  const card = (token: Token, color: string) => (
    <div className="p-3 rounded-xl bg-[#252229] border border-[#403947]">
      <span className="text-[11px] text-[#B0ABB5] uppercase tracking-wider block mb-1 font-sans">If {token} wins</span>
      {model.payouts[token]
        ? <span className={`text-lg font-bold ${color} tabular-nums tracking-tight`}>{model.payouts[token]}</span>
        : <span className="block text-xs text-[#B0ABB5]">{empty}</span>}
      <span className="block text-[10px] text-[#B0ABB5]/70 mt-0.5">{model.payoutNote}</span>
    </div>
  );
  return (
    <div className="grid grid-cols-2 gap-3 text-center font-mono">
      {card('YES', 'text-[#4FDBC8]')}
      {card('NO', 'text-[#F3A6C8]')}
    </div>
  );
}

/** V2.1 markets only: when trading stops (the cutoff) or that it closed early. Nothing for V2 markets. */
export function TradingWindowNote({ status }: { status: { open: boolean; text: string } | null }) {
  if (!status) return null;
  return (
    <p className={`rounded-xl border px-3 py-2 font-mono text-xs ${status.open ? 'border-[#403947] text-[#B0ABB5]' : 'border-[#F2C66D]/40 bg-[#F2C66D]/10 text-[#F2C66D]'}`}>
      {status.text}
    </p>
  );
}
