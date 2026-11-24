import { aiPicksYes } from './market-insight';

/**
 * One display model for every market number and trade label (rebuild plan Phase 2).
 *
 * The UI shows four different kinds of numbers that look alike; each gets its own label here so they can never be
 * confused:
 *   - V2 market price: what a YES/NO share costs, from the AMM (0–1 YES probability).
 *   - V1 pool share: how the follow/fade pools split the stakes. Not a probability.
 *   - Venue odds: the price on Polymarket / Kalshi / Manifold.
 *   - AI forecast: the model's YES probability; confidence is the model's self-rating, not a probability.
 * Trades are always Buy YES / Buy NO. Follow/Fade is only a hint relative to the AI's pick.
 * Pure functions, no I/O. Reuses aiPicksYes from market-insight.ts (the one definition of "the AI picked YES").
 */

export type Token = 'YES' | 'NO';

/** The AI's pick as YES/NO. A missing pick is null (aiPicksYes would default it to YES; display must not invent one). */
export function aiPickLabel(prediction: string | null | undefined): Token | null {
  if (prediction === null || prediction === undefined || String(prediction).trim() === '') return null;
  return aiPicksYes(prediction) ? 'YES' : 'NO';
}

export function tradeButton(input: { token: Token; aiPick: Token | null }): { label: string; hint: string | null } {
  return {
    label: `Buy ${input.token}`,
    hint: input.aiPick === null ? null : input.token === input.aiPick ? 'Follows the AI' : 'Against the AI',
  };
}

export function positionLabel(input: { token: Token; aiPick: Token | null }): string {
  if (input.aiPick === null) return `${input.token} position`;
  return `${input.token} position (${input.token === input.aiPick ? 'follows' : 'against'} the AI)`;
}

export type PriceInput =
  | { kind: 'v2-price'; yesProbability: number }
  | { kind: 'v1-pool'; yesShare: number }
  | { kind: 'venue-odds'; yesProbability: number; source: string }
  | { kind: 'ai-forecast'; yesProbability: number }
  | { kind: 'confidence'; percent: number };

const unit = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1;
const pct = (v: number) => Math.round(v * 100);

/**
 * Label and text for one number. Returns null for a value on the wrong scale (for example a 0–100 AI probability
 * passed where a 0–1 price is expected), so a mix-up shows nothing rather than a wrong number.
 */
export function priceDisplay(input: PriceInput): { label: string; text: string } | null {
  switch (input.kind) {
    case 'v2-price':
      return unit(input.yesProbability)
        ? { label: 'Market price', text: `YES ${pct(input.yesProbability)}¢ · NO ${100 - pct(input.yesProbability)}¢` }
        : null;
    case 'v1-pool':
      return unit(input.yesShare)
        ? { label: 'Pool share', text: `YES side ${pct(input.yesShare)}% · NO side ${100 - pct(input.yesShare)}%` }
        : null;
    case 'venue-odds':
      return unit(input.yesProbability)
        ? { label: `${input.source} odds`, text: `YES ${pct(input.yesProbability)}% · NO ${100 - pct(input.yesProbability)}%` }
        : null;
    case 'ai-forecast':
      return unit(input.yesProbability) ? { label: 'AI forecast', text: `${pct(input.yesProbability)}% YES` } : null;
    case 'confidence': {
      const p = input.percent;
      // 0–100 scale only; a value between 0 and 1 is almost certainly a 0–1 fraction passed by mistake.
      const ok = Number.isFinite(p) && p <= 100 && (p === 0 || p >= 1);
      return ok ? { label: 'Self-rated confidence', text: `${Math.round(p)}%` } : null;
    }
  }
}
