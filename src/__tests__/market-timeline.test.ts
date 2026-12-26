import { describe, expect, it } from 'vitest';
import { buildTimelineSteps, tradingStopTime } from '@/lib/market-timeline';

const close = 1_800_000_000;
const base = { resolutionTime: close, resolved: false, now: close - 10_000 };

describe('tradingStopTime', () => {
  it('is close time minus the cutoff duration', () => {
    expect(tradingStopTime(close, 3600)).toBe(close - 3600);
  });
  it('is null when there is no cutoff', () => {
    expect(tradingStopTime(close, null)).toBeNull();
    expect(tradingStopTime(close, undefined)).toBeNull();
  });
});

describe('buildTimelineSteps', () => {
  it('keeps the legacy five steps for markets without a trading cutoff', () => {
    const steps = buildTimelineSteps(base);
    expect(steps).toHaveLength(5);
    expect(steps[2].title).toBe('3. Market Lock');
    expect(steps[1].desc).toMatch(/Follow or Fade/);
  });

  it('describes trading, the challenge and the payout for V2.1 markets', () => {
    const steps = buildTimelineSteps({ ...base, tradingCutoff: 3600, livenessSeconds: 86400 });
    const text = steps.map((s) => `${s.title} ${s.desc}`).join(' ');
    expect(text).not.toMatch(/AMM|collateral/);
    expect(text).toMatch(/1 USDC/);
    expect(text).toMatch(/challenge/i);
    expect(text).toMatch(/void/i);
    expect(text).not.toMatch(/pro-rata|Follow or Fade|pool initialized/i);
    expect(steps.some((s) => s.title.includes('Trading Stops'))).toBe(true);
  });

  it('shows the real trading stop time, not the close time', () => {
    const steps = buildTimelineSteps({ ...base, tradingCutoff: 3600 });
    const stop = steps.find((s) => s.title.includes('Trading Stops'))!;
    const closeStep = steps.find((s) => s.title.includes('Market Closes'))!;
    expect(stop.timestamp).toBe(close - 3600);
    expect(closeStep.timestamp).toBe(close);
  });

  it('marks trading stopped once past the cutoff but before close', () => {
    const steps = buildTimelineSteps({ ...base, tradingCutoff: 3600, now: close - 100 });
    expect(steps.find((s) => s.title.includes('Trading Stops'))!.state).toBe('complete');
    expect(steps.find((s) => s.title.includes('Market Closes'))!.state).toBe('upcoming');
  });

  it('marks the dispute window active when pending and settled when resolved', () => {
    const pending = buildTimelineSteps({ ...base, tradingCutoff: 3600, now: close + 10, status: 'PENDING_RESOLUTION' });
    expect(pending.find((s) => s.title.includes('Dispute'))!.state).toBe('active');
    const done = buildTimelineSteps({ ...base, tradingCutoff: 3600, now: close + 10, resolved: true, outcome: 'YES' });
    expect(done.every((s) => s.state === 'complete')).toBe(true);
  });

  it('shows the void path for voided V2.1 markets', () => {
    const steps = buildTimelineSteps({ ...base, tradingCutoff: 3600, now: close + 10, status: 'VOIDED' });
    expect(steps[steps.length - 1].desc).toMatch(/every share pays 0.50 USDC/i);
    expect(steps[steps.length - 1].state).toBe('cancelled');
  });
});
