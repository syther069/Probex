/**
 * X Intents outcome window: the one source of truth for how far ahead an intent's outcome may be. Pure.
 *
 * The outcome time is the intent's close (its deadline, or a scheduled release, which trading must stop before). It is
 * measured from the moment of each check (scan, validation, operator approval, publication and every publish retry),
 * so an intent that waited too long fails at the next check.
 *
 * X_INTENTS_V2=true: at least 24 hours and strictly under one calendar year (UTC).
 * Otherwise (the owner's current setting, 2026-12-13): at least 24 hours and at most 45 days, both ends included.
 * X_INTENTS_MAX_DAYS (a whole number from 2 to 45) narrows that maximum for one batch; it never widens it.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
export const V2_MIN_OUTCOME_MS = 24 * HOUR_MS;
export const DEFAULT_MIN_HOURS = 24;
export const DEFAULT_MAX_DAYS = 45;

type Env = Record<string, string | undefined>;

export function xIntentsV2Enabled(env: Env = process.env): boolean {
  return env.X_INTENTS_V2?.trim().toLowerCase() === 'true';
}

/**
 * The same UTC date and time one year later. Feb 29 has no partner, so it maps to Feb 28: a market published on a leap
 * day must close before Feb 28 of the next year at the same time.
 */
export function addCalendarYearUtc(ms: number): number {
  const d = new Date(ms);
  const year = d.getUTCFullYear() + 1;
  const month = d.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(d.getUTCDate(), lastDay), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
}

/** X_INTENTS_MAX_DAYS when it is a whole number from 2 to 45, else the default 45. */
function batchMaxDays(env: Env): number {
  const raw = env.X_INTENTS_MAX_DAYS?.trim() ?? '';
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  return n >= 2 && n <= DEFAULT_MAX_DAYS ? n : DEFAULT_MAX_DAYS;
}

export type OutcomeWindow = { earliestMs: number; latestExclusiveMs: number; label: string };

/** The allowed outcome range at `nowMs`. Default: latestExclusiveMs is 45 days plus 1 ms (45 days is allowed). */
export function outcomeWindow(nowMs: number, env: Env = process.env): OutcomeWindow {
  if (xIntentsV2Enabled(env)) {
    return { earliestMs: nowMs + V2_MIN_OUTCOME_MS, latestExclusiveMs: addCalendarYearUtc(nowMs), label: '24 hours to under 1 year' };
  }
  const maxDays = batchMaxDays(env);
  return {
    earliestMs: nowMs + DEFAULT_MIN_HOURS * HOUR_MS, latestExclusiveMs: nowMs + maxDays * DAY_MS + 1,
    label: `${DEFAULT_MIN_HOURS} hours to ${maxDays} days`,
  };
}

/** Why an outcome at `closeMs` is outside the window at `nowMs`, or null when it is inside. */
export function outcomeWindowProblem(closeMs: number, nowMs: number, env: Env = process.env): string | null {
  if (!Number.isFinite(closeMs)) return 'no valid deadline or outcome time';
  if (closeMs <= nowMs) return 'the outcome time has already passed';
  const w = outcomeWindow(nowMs, env);
  if (!xIntentsV2Enabled(env)) {
    return closeMs < w.earliestMs || closeMs >= w.latestExclusiveMs ? `deadline must be ${w.label} out` : null;
  }
  if (closeMs < w.earliestMs) return 'the outcome must be at least 24 hours away';
  if (closeMs >= w.latestExclusiveMs) return 'the outcome must be under one year away';
  return null;
}
