/**
 * Market-price scoring baseline (rebuild plan Phase 4). It used to be one AMM spot read 20 minutes before close, which
 * a single trade could move. Now it is the time-weighted P(YES) over the 30 minutes before the freeze time (the V2.1
 * trading cutoff, after which the price cannot move), and it is skipped when the pool is thin. Pure functions.
 */
export const BASELINE_TWAP_WINDOW_SECONDS = 30 * 60;
export const BASELINE_MIN_POINTS = 3;
const V2_FREEZE_BEFORE_CLOSE_SECONDS = 20 * 60;

export function baselineMinLiquidityRaw(): bigint {
  const n = Number(process.env.BASELINE_MIN_LIQUIDITY_USDC ?? 100);
  return BigInt(Math.round((Number.isFinite(n) && n >= 0 ? n : 100) * 1_000_000));
}

type Point = { pYes: number; observedAt: string };

/** Each point's price holds until the next point; the last point before the window carries in. */
export function timeWeightedPYes(points: Point[], windowStart: number, windowEnd: number, minPoints = BASELINE_MIN_POINTS): number | null {
  const sorted = points
    .map((p) => ({ pYes: p.pYes, at: Date.parse(p.observedAt) / 1000 }))
    .filter((p) => Number.isFinite(p.at) && Number.isFinite(p.pYes) && p.at <= windowEnd)
    .sort((a, b) => a.at - b.at);
  if (sorted.filter((p) => p.at >= windowStart).length < minPoints) return null;
  let weighted = 0;
  let covered = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    const from = Math.max(sorted[i].at, windowStart);
    const to = i + 1 < sorted.length ? Math.min(sorted[i + 1].at, windowEnd) : windowEnd;
    if (to > from) {
      weighted += sorted[i].pYes * (to - from);
      covered += to - from;
    }
  }
  return covered > 0 ? weighted / covered : null;
}

/** V2.1 markets freeze at their trading cutoff; V2 markets 20 minutes before close (as before). */
export function baselineFreezeAt(closesAt: number, tradingCutoff: number | null): number {
  return closesAt - (tradingCutoff && tradingCutoff > 0 ? tradingCutoff : V2_FREEZE_BEFORE_CLOSE_SECONDS);
}

export function baselineLiquidityOk(yesReserve: bigint, noReserve: bigint, minRaw = baselineMinLiquidityRaw()): boolean {
  return (yesReserve < noReserve ? yesReserve : noReserve) >= minRaw;
}

export function marketBaseline(input: { points: Point[]; freezeAt: number; reserves: readonly [bigint, bigint] }): number | null {
  if (!baselineLiquidityOk(input.reserves[0], input.reserves[1])) return null;
  return timeWeightedPYes(input.points, input.freezeAt - BASELINE_TWAP_WINDOW_SECONDS, input.freezeAt);
}
