import { describe, expect, it } from 'vitest';
import { baselineFreezeAt, baselineLiquidityOk, marketBaseline, timeWeightedPYes } from '@/lib/baseline-twap';

const T = 1_800_000_000;
const pt = (secondsBeforeEnd: number, pYes: number) => ({ pYes, observedAt: new Date((T - secondsBeforeEnd) * 1000).toISOString() });

describe('timeWeightedPYes', () => {
  it('weights each price by how long it held inside the window', () => {
    // 0.4 from -30 min (carried in from -40 min) to -20 min, 0.6 from -20 min to the end: (10×0.4 + 20×0.6) / 30.
    const twap = timeWeightedPYes([pt(2_400, 0.4), pt(1_200, 0.6), pt(600, 0.6), pt(300, 0.6)], T - 1_800, T);
    expect(twap).toBeCloseTo((600 * 0.4 + 1_200 * 0.6) / 1_800, 6);
  });

  it('needs at least 3 points inside the window', () => {
    expect(timeWeightedPYes([pt(2_400, 0.4), pt(600, 0.6)], T - 1_800, T)).toBeNull();
  });

  it('a single spike just before the cutoff barely moves it', () => {
    const points = [pt(1_790, 0.5), pt(1_200, 0.5), pt(600, 0.5), pt(30, 0.95)];
    const twap = timeWeightedPYes(points, T - 1_800, T)!;
    expect(twap).toBeLessThan(0.52);
    expect(twap).toBeGreaterThan(0.5);
  });
});

describe('freeze time and liquidity floor', () => {
  it('freezes at the V2.1 trading cutoff, or 20 minutes before close for V2', () => {
    expect(baselineFreezeAt(T, 900)).toBe(T - 900);
    expect(baselineFreezeAt(T, null)).toBe(T - 1_200);
  });

  it('skips the market baseline when the thinner reserve is below 100 USDC', () => {
    expect(baselineLiquidityOk(25_000_000n, 25_000_000n)).toBe(false);
    expect(baselineLiquidityOk(150_000_000n, 100_000_000n)).toBe(true);
  });

  it('marketBaseline combines them: null without liquidity or enough points', () => {
    const points = [pt(1_790, 0.5), pt(1_200, 0.5), pt(600, 0.5)];
    expect(marketBaseline({ points, freezeAt: T, reserves: [150_000_000n, 150_000_000n] })).toBeCloseTo(0.5, 6);
    expect(marketBaseline({ points, freezeAt: T, reserves: [10_000_000n, 10_000_000n] })).toBeNull();
    expect(marketBaseline({ points: points.slice(0, 1), freezeAt: T, reserves: [150_000_000n, 150_000_000n] })).toBeNull();
  });
});
