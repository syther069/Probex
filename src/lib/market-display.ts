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

/** A hint shown inside a sentence, such as "Buy YES (against the AI)": lowercase the first letter only, so AI keeps its capitals. */
export function inlineHint(hint: string): string {
  return hint.charAt(0).toLowerCase() + hint.slice(1);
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

/** The subset of a market's analysis the display helpers read. */
export type AnalysisLike = {
  prediction?: string | null;
  probability?: number | null;
  confidence?: number | null;
  provenance?: { model?: string | null } | null;
  /** Set on markets mirrored from another venue: they carry the venue price, not an ArcSignal forecast. */
  source?: string | null;
} | null | undefined;

/** Marker of the old keyword heuristic that promote-live-markets used to store as if it were AI output. */
const HEURISTIC_MODEL = 'deterministic-live-market-signal';

/**
 * True only for a real ArcSignal forecast. Mirrored external markets (old rows carry the keyword-heuristic marker,
 * new rows carry `source`) and analyses without a pick are not AI output and must show "No ArcSignal forecast".
 */
/** Markets published from an X Intent store `source: 'x-intent'`; they are ArcSignal's own markets, not venue mirrors. */
export const X_INTENT_SOURCE = 'x-intent';

/** A market mirrored from an outside venue (Polymarket, Kalshi, ...): it carries a venue source or a thesis side. */
export function isMirroredVenueAnalysis(analysis: (AnalysisLike & { thesisSide?: string | null }) | null | undefined): boolean {
  if (!analysis) return false;
  if (analysis.thesisSide) return true;
  return Boolean(analysis.source) && analysis.source !== X_INTENT_SOURCE;
}

export function hasArcSignalForecast(analysis: AnalysisLike): boolean {
  if (!analysis) return false;
  if (isMirroredVenueAnalysis(analysis)) return false;
  if (analysis.provenance?.model === HEURISTIC_MODEL) return false;
  return aiPickLabel(analysis.prediction) !== null;
}

/** The AI's YES probability as 0–1 (stored as 0–100), or null without a real forecast or for an invalid value. */
export function aiForecastYes(analysis: AnalysisLike): number | null {
  if (!hasArcSignalForecast(analysis)) return null;
  const p = Number(analysis?.probability);
  return Number.isFinite(p) && p >= 0 && p <= 100 ? p / 100 : null;
}

/**
 * A UI market's AI fields as labeled text (dashboard, feed). `hasForecast` comes from toUiMarket; without it the market
 * has no real ArcSignal forecast, so nothing is shown as AI output.
 */
export function aiSummary(m: {
  hasForecast?: boolean;
  agentPick?: string | null;
  probability?: number | null;
  confidence?: number | null;
}): { pick: Token | null; forecast: string | null; confidence: string | null } {
  if (!m.hasForecast) return { pick: null, forecast: null, confidence: null };
  const pick = aiPickLabel(m.agentPick);
  if (!pick) return { pick: null, forecast: null, confidence: null };
  const p = Number(m.probability);
  const forecast = Number.isFinite(p) && p >= 0 && p <= 100 ? priceDisplay({ kind: 'ai-forecast', yesProbability: p / 100 }) : null;
  const conf = m.confidence === null || m.confidence === undefined ? null : priceDisplay({ kind: 'confidence', percent: Number(m.confidence) });
  return {
    pick,
    forecast: forecast ? `${forecast.label} ${forecast.text}` : null,
    confidence: conf ? `${conf.label} ${conf.text}` : null,
  };
}

/** The token a V1 stake backs: follow (0) backs the AI's pick, fade (1) the other token. */
export function stakeToken(side: 0 | 1 | number, agentPick: string | null | undefined): Token {
  const followYes = aiPicksYes(agentPick);
  return (side === 0) === followYes ? 'YES' : 'NO';
}

/**
 * The side the V1 follow pool / V2 FOLLOW trade backs: the AI's pick, or for a mirrored venue market the thesis side
 * stored at promotion (not an AI pick). Undefined when neither is stored; aiPicksYes then defaults to YES.
 */
export function followSideOf(analysis: (AnalysisLike & { thesisSide?: string | null }) | null | undefined): string | undefined {
  return analysis?.prediction ?? analysis?.thesisSide ?? undefined;
}

/** The token the follow side buys and the real AI pick (null without an ArcSignal forecast), from a stored analysis. */
export function sideTokens(analysis: (AnalysisLike & { thesisSide?: string | null }) | null | undefined): {
  followToken: Token;
  aiPick: Token | null;
} {
  return {
    followToken: aiPicksYes(followSideOf(analysis)) ? 'YES' : 'NO',
    aiPick: hasArcSignalForecast(analysis) ? aiPickLabel(analysis?.prediction) : null,
  };
}

/** The on-chain V1 side (0 = follow, 1 = fade) that buys `token`, given the follow side (AI pick or thesis side). */
export function sideForToken(token: Token, followSide: string | null | undefined): 0 | 1 {
  const followToken: Token = aiPicksYes(followSide) ? 'YES' : 'NO';
  return token === followToken ? 0 : 1;
}

/** The token that won, from the product outcome label (FOLLOW = the follow side won). Null without a recorded result. */
export function winningToken(outcome: string | null | undefined, followSide: string | null | undefined): Token | null {
  if (outcome !== 'FOLLOW' && outcome !== 'FADE') return null;
  const followToken: Token = aiPicksYes(followSide) ? 'YES' : 'NO';
  return outcome === 'FOLLOW' ? followToken : followToken === 'YES' ? 'NO' : 'YES';
}
