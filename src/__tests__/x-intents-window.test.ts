import { describe, expect, it } from 'vitest';
import { addCalendarYearUtc, outcomeWindow, outcomeWindowProblem, xIntentsV2Enabled } from '@/lib/x-intents-window';

const H = 3_600_000;
const D = 24 * H;
const at = (iso: string) => Date.parse(iso);
const V2 = { X_INTENTS_V2: 'true' };
const now = at('2027-03-10T12:00:00Z');

describe('X Intents V2 switch', () => {
  it('is off unless X_INTENTS_V2 is exactly true', () => {
    expect(xIntentsV2Enabled({})).toBe(false);
    expect(xIntentsV2Enabled({ X_INTENTS_V2: '1' })).toBe(false);
    expect(xIntentsV2Enabled({ X_INTENTS_V2: ' TRUE ' })).toBe(true);
  });
});

describe('calendar year in UTC', () => {
  it('keeps the same date and time next year', () => {
    expect(new Date(addCalendarYearUtc(at('2027-03-10T12:00:00Z'))).toISOString()).toBe('2028-03-10T12:00:00.000Z');
  });
  it('maps Feb 29 to Feb 28 of the next year, same time', () => {
    expect(new Date(addCalendarYearUtc(at('2028-02-29T08:30:00Z'))).toISOString()).toBe('2029-02-28T08:30:00.000Z');
  });
  it('crosses a leap day as a calendar year, not 365 days', () => {
    expect(addCalendarYearUtc(at('2027-03-10T00:00:00Z')) - at('2027-03-10T00:00:00Z')).toBe(366 * D);
  });
});

describe('V2 outcome window: 24 hours to strictly under one calendar year', () => {
  const problem = (closeMs: number) => outcomeWindowProblem(closeMs, now, V2);
  it('rejects 23 h 59 min', () => expect(problem(now + 24 * H - 60_000)).toMatch(/at least 24 hours/));
  it('accepts exactly 24 hours', () => expect(problem(now + 24 * H)).toBeNull());
  it('accepts 7, 30 and 90 days', () => {
    for (const days of [7, 30, 90]) expect(problem(now + days * D)).toBeNull();
  });
  it('accepts one second under one calendar year', () => expect(problem(at('2028-03-10T11:59:59Z'))).toBeNull());
  it('rejects exactly one calendar year', () => expect(problem(at('2028-03-10T12:00:00Z'))).toMatch(/under one year/));
  it('rejects more than one year', () => expect(problem(at('2029-01-01T00:00:00Z'))).toMatch(/under one year/));
  it('rejects an outcome already in the past', () => expect(problem(now - H)).toMatch(/already passed/));
  it('rejects an invalid time', () => expect(problem(Number.NaN)).toMatch(/no valid/));
  it('measures from the moment of the check, so a delayed approval or publish can fail', () => {
    const close = now + 30 * H;
    expect(outcomeWindowProblem(close, now, V2)).toBeNull();
    expect(outcomeWindowProblem(close, now + 7 * H, V2)).toMatch(/at least 24 hours/);
  });
  it('is plain UTC arithmetic across a daylight saving change (US clocks move on 2027-03-14)', () => {
    // A 14:00 ET release after the change is 18:00Z; exactly 24 h before it is still allowed.
    const release = at('2027-03-15T18:00:00Z');
    expect(outcomeWindowProblem(release, release - 24 * H, V2)).toBeNull();
    expect(outcomeWindowProblem(release, release - 24 * H + 1000, V2)).toMatch(/at least 24 hours/);
  });
  it('reports the bounds for prompts', () => {
    const w = outcomeWindow(now, V2);
    expect(w.label).toBe('24 hours to under 1 year');
    expect(w.earliestMs).toBe(now + 24 * H);
    expect(w.latestExclusiveMs).toBe(at('2028-03-10T12:00:00Z'));
  });
});

describe('default window while X_INTENTS_V2 is off: 24 hours to 45 days (owner setting 2026-12-13)', () => {
  const problem = (closeMs: number) => outcomeWindowProblem(closeMs, now, {});
  it('allows exactly 24 hours and exactly 45 days, and nothing outside', () => {
    expect(problem(now + 24 * H - 60_000)).toMatch(/24 hours to 45 days/); // 23 h 59 m
    expect(problem(now + 24 * H)).toBeNull();
    expect(problem(now + 3 * D)).toBeNull();
    expect(problem(now + 45 * D)).toBeNull();
    expect(problem(now + 45 * D + 1000)).toMatch(/24 hours to 45 days/);
  });
  it('labels the bounds', () => expect(outcomeWindow(now, {}).label).toBe('24 hours to 45 days'));
});

describe('X_INTENTS_MAX_DAYS with X_INTENTS_V2=true: the presentation batch window', () => {
  const env = { ...V2, X_INTENTS_MAX_DAYS: '15' };
  const problem = (closeMs: number) => outcomeWindowProblem(closeMs, now, env);
  it('allows 24 hours to exactly 15 days', () => {
    expect(problem(now + 24 * H)).toBeNull();
    expect(problem(now + 8 * D)).toBeNull();
    expect(problem(now + 15 * D)).toBeNull();
    expect(outcomeWindow(now, env).label).toBe('24 hours to 15 days');
  });
  it('rejects under 24 hours, 16 days and 100 days', () => {
    expect(problem(now + 23 * H)).toMatch(/at least 24 hours/);
    expect(problem(now + 16 * D)).toMatch(/24 hours to 15 days/);
    expect(problem(now + 100 * D)).toMatch(/24 hours to 15 days/);
  });
  it('keeps the one-year V2 window when the batch setting is absent or invalid', () => {
    for (const v of [undefined, '', '0', '400', 'abc']) {
      expect(outcomeWindow(now, { ...V2, X_INTENTS_MAX_DAYS: v }).label).toBe('24 hours to under 1 year');
      expect(outcomeWindowProblem(now + 100 * D, now, { ...V2, X_INTENTS_MAX_DAYS: v })).toBeNull();
    }
  });
});

describe('X_INTENTS_MAX_DAYS narrows the default window for one batch', () => {
  const env = { X_INTENTS_MAX_DAYS: '15' };
  const problem = (closeMs: number) => outcomeWindowProblem(closeMs, now, env);
  it('allows 24 hours to exactly 15 days, and rejects 15 days plus a second', () => {
    expect(problem(now + 24 * H)).toBeNull();
    expect(problem(now + 15 * D)).toBeNull();
    expect(problem(now + 15 * D + 1000)).toMatch(/24 hours to 15 days/);
    expect(outcomeWindow(now, env).label).toBe('24 hours to 15 days');
  });
  it('never widens past 45 days, and ignores values that are not whole days from 2 to 45', () => {
    for (const v of ['60', '1', '0', '-3', '7.5', 'abc', '']) expect(outcomeWindow(now, { X_INTENTS_MAX_DAYS: v }).label).toBe('24 hours to 45 days');
  });
});
