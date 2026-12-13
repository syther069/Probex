/**
 * AI usage accounting and budgets (X Intents V2 Stage B, plan phase 15). Pure: pricing, reading xAI's usage object,
 * what one attempt costs, budget settings, the operating mode and the per-run allowance. The database side is in
 * ai-usage-store.ts.
 *
 * Truth order for cost: the cost xAI bills (usage.cost_in_usd_ticks) > an estimate from the reported tokens and
 * search items at the published rates > the estimate reserved before the call. Each record says which it is.
 */
import type { XaiUsageEvent } from '@/lib/xai';
import type { IntentGroup } from '@/lib/x-intents-types';

/** Published xAI rates for grok-4.7, in USD. Recheck the source before relying on them; xAI bills what it bills. */
export const XAI_PRICING = {
  source: 'docs.x.ai/developers/pricing (served from docs.grok.com), read 2026-12-12',
  model: 'grok-4.7',
  inputPerM: 2, cachedInputPerM: 0.5, outputPerM: 6,
  longContextTokens: 200_000, longInputPerM: 4, longCachedInputPerM: 1, longOutputPerM: 12,
  xPostPerItem: 5 / 1000, xProfilePerItem: 10 / 1000, webSearchPerCall: 5 / 1000,
} as const;

/** xAI reports cost in ticks: 1 USD = 10^10 ticks. */
export const USD_TICKS = 10_000_000_000;

export type ParsedUsage = {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  reasoningTokens: number | null;
  xPosts: number | null;
  xProfiles: number | null;
  webSearches: number | null;
  billedUsd: number | null;
};

const count = (...values: unknown[]): number | null => {
  for (const v of values) {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) return n;
  }
  return null;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** Sum of the tool-usage map entries whose key matches (xAI names them SERVER_SIDE_TOOL_WEB_SEARCH and the like). */
function toolCount(map: Record<string, unknown>, pattern: RegExp): number | null {
  let total: number | null = null;
  for (const [key, value] of Object.entries(map)) {
    if (!pattern.test(key)) continue;
    const n = count(value);
    if (n !== null) total = (total ?? 0) + n;
  }
  return total;
}

/**
 * xAI's usage object, read tolerantly: the docs mix Responses and chat-style names. A part that is missing stays null
 * (unknown), never 0. Null when there is no usage object at all.
 */
export function parseXaiUsage(usage: unknown): ParsedUsage | null {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
  const u = usage as Record<string, unknown>;
  const ticks = count(u.cost_in_usd_ticks);
  const details = obj(u.server_side_tool_usage_details);
  return {
    inputTokens: count(u.input_tokens, u.prompt_tokens),
    outputTokens: count(u.output_tokens, u.completion_tokens),
    cachedTokens: count(obj(u.input_tokens_details).cached_tokens, u.cached_prompt_text_tokens, obj(u.prompt_tokens_details).cached_tokens),
    reasoningTokens: count(obj(u.output_tokens_details).reasoning_tokens, u.reasoning_tokens, obj(u.completion_tokens_details).reasoning_tokens),
    xPosts: count(details.x_posts_fetched),
    xProfiles: count(details.x_users_fetched),
    webSearches: toolCount(obj(u.server_side_tool_usage), /web_search/i),
    billedUsd: ticks === null ? null : ticks / USD_TICKS,
  };
}

/** Cost of a usage report at the published rates (input includes cached tokens, priced at the cached rate). */
export function estimateFromUsage(u: ParsedUsage): number {
  const p = XAI_PRICING;
  const input = u.inputTokens ?? 0;
  const cached = Math.min(u.cachedTokens ?? 0, input);
  const long = input >= p.longContextTokens;
  const tokens = ((input - cached) * (long ? p.longInputPerM : p.inputPerM)
    + cached * (long ? p.longCachedInputPerM : p.cachedInputPerM)
    + (u.outputTokens ?? 0) * (long ? p.longOutputPerM : p.outputPerM)) / 1_000_000;
  return tokens + (u.xPosts ?? 0) * p.xPostPerItem + (u.xProfiles ?? 0) * p.xProfilePerItem + (u.webSearches ?? 0) * p.webSearchPerCall;
}

/** What to hold for one call: the default until 5 real costs exist, then the larger of it and their 90th percentile. */
export function estimateFor(defaultUsd: number, recentUsd: number[]): number {
  const costs = recentUsd.filter((c) => Number.isFinite(c) && c >= 0).sort((a, b) => a - b);
  if (costs.length < 5) return defaultUsd;
  const p90 = costs[Math.min(costs.length - 1, Math.ceil(0.9 * costs.length) - 1)];
  return Math.max(defaultUsd, p90);
}

/** Masks key text a provider may echo in an error (xAI keys, bearer tokens, sk-/pk- style keys) before it is stored. */
export function redactSecrets(text: string): string {
  return text
    .replace(/\bxai-[A-Za-z0-9_*-]+(?:\.[A-Za-z0-9_*-]+)*/g, 'xai-[redacted]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/g, '[redacted]');
}

export type CostSource = 'billed' | 'estimated' | 'none' | 'unknown';
export type AttemptStatus = 'settled' | 'failed' | 'unreconciled';

/**
 * What one HTTP attempt counts as. A request xAI refused (bad request or key, no credits, rate limit) is free; a server
 * error is counted as 0 but marked unknown; a timeout or dropped connection keeps the reserved estimate, because the
 * work may have run and been billed.
 */
export function attemptCost(event: XaiUsageEvent, reservedEstimateUsd: number): { usd: number; source: CostSource; status: AttemptStatus } {
  if (event.outcome === 'http_error') {
    const status = event.status ?? 0;
    return { usd: 0, source: status >= 500 ? 'unknown' : 'none', status: 'failed' };
  }
  if (event.outcome === 'ok') {
    const u = parseXaiUsage(event.usage);
    if (u?.billedUsd !== null && u?.billedUsd !== undefined) return { usd: u.billedUsd, source: 'billed', status: 'settled' };
    if (u && ((u.inputTokens ?? 0) > 0 || (u.outputTokens ?? 0) > 0)) return { usd: estimateFromUsage(u), source: 'estimated', status: 'settled' };
  }
  return { usd: Math.max(0, reservedEstimateUsd), source: 'estimated', status: 'unreconciled' };
}

// ---------------------------------------------------------------------------------------------------------------
// Budgets and modes

export type BudgetConfig = {
  /** X_INTENTS_BUDGET_ENFORCE=true: X Intents refuses paid calls that do not fit. Off: usage is only recorded. */
  enforce: boolean;
  dailyUsd: number | null;
  monthlyUsd: number | null;
  maxPerRunUsd: number | null;
  maxPerCandidateUsd: number | null;
  /** Shared limits across every AI feature (AI_DAILY_BUDGET_USD, AI_MONTHLY_BUDGET_USD). */
  globalDailyUsd: number | null;
  globalMonthlyUsd: number | null;
  /** Share of shared limits and of the entered balance that X Intents leaves for other features (0 to 90). */
  reservePercent: number;
  /** A balance the owner read off console.x.ai, and when (xAI has no balance API). */
  balanceUsd: number | null;
  balanceAt: string | null;
};

type Env = Record<string, string | undefined>;
const usd = (value: string | undefined): number | null => {
  if (value === undefined || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

export function budgetConfig(env: Env = process.env): BudgetConfig {
  const reserve = usd(env.X_INTENTS_CREDIT_RESERVE_PERCENT);
  const balanceAt = env.XAI_CREDIT_BALANCE_AT?.trim() ? Date.parse(env.XAI_CREDIT_BALANCE_AT.trim()) : Number.NaN;
  return {
    enforce: env.X_INTENTS_BUDGET_ENFORCE?.trim().toLowerCase() === 'true',
    dailyUsd: usd(env.X_INTENTS_DAILY_BUDGET_USD),
    monthlyUsd: usd(env.X_INTENTS_MONTHLY_BUDGET_USD),
    maxPerRunUsd: usd(env.X_INTENTS_MAX_COST_PER_RUN_USD),
    maxPerCandidateUsd: usd(env.X_INTENTS_MAX_COST_PER_CANDIDATE_USD),
    globalDailyUsd: usd(env.AI_DAILY_BUDGET_USD),
    globalMonthlyUsd: usd(env.AI_MONTHLY_BUDGET_USD),
    reservePercent: reserve === null ? 10 : Math.min(90, reserve),
    // A balance counts only with its date: without one, spend since then cannot be taken off it.
    balanceUsd: Number.isFinite(balanceAt) ? usd(env.XAI_CREDIT_BALANCE_USD) : null,
    balanceAt: Number.isFinite(balanceAt) && usd(env.XAI_CREDIT_BALANCE_USD) !== null ? new Date(balanceAt).toISOString() : null,
  };
}

/** Money already counted (settled attempts plus open reservations), in USD. */
export type SpendSummary = {
  xIntentsDay: number;
  xIntentsMonth: number;
  globalDay: number;
  globalMonth: number;
  /** Every xAI feature since balanceAt (0 when no balance is entered). */
  sinceBalance: number;
};

export type OperatingMode = 'normal' | 'efficient' | 'conservation' | 'critical' | 'exhausted' | 'unconfigured';

/**
 * The mode from the most restrictive configured limit: normal above 50% left, efficient 25–50%, conservation 10–25%,
 * critical under 10%, exhausted at 0. Shared limits and the balance count only the part X Intents may use (after the
 * reserve). No limit configured is "unconfigured", never unlimited.
 */
export function operatingMode(c: BudgetConfig, s: SpendSummary): { mode: OperatingMode; remaining: number | null; limiting: string | null } {
  const share = 1 - c.reservePercent / 100;
  const limits: [string, number | null, number][] = [
    ['X Intents daily budget', c.dailyUsd, s.xIntentsDay],
    ['X Intents monthly budget', c.monthlyUsd, s.xIntentsMonth],
    ['shared daily AI budget', c.globalDailyUsd === null ? null : c.globalDailyUsd * share, s.globalDay],
    ['shared monthly AI budget', c.globalMonthlyUsd === null ? null : c.globalMonthlyUsd * share, s.globalMonth],
    ['xAI balance you entered', c.balanceUsd === null ? null : c.balanceUsd * share, s.sinceBalance],
  ];
  let best: { remaining: number; limiting: string } | null = null;
  for (const [name, limit, used] of limits) {
    if (limit === null) continue;
    const remaining = limit <= 0 ? 0 : Math.max(0, (limit - used) / limit);
    if (!best || remaining < best.remaining) best = { remaining, limiting: name };
  }
  if (!best) return { mode: 'unconfigured', remaining: null, limiting: null };
  const r = best.remaining;
  const mode: OperatingMode = r <= 0 ? 'exhausted' : r < 0.1 ? 'critical' : r < 0.25 ? 'conservation' : r < 0.5 ? 'efficient' : 'normal';
  return { mode, remaining: r, limiting: best.limiting };
}

export type ModePolicy = { paidAllowed: boolean; scanGroups: IntentGroup[]; maxCounterCases: number | null; backfill: boolean };

/**
 * What each mode allows, using only what the job can vary today. Efficient: no backfill of older drafts.
 * Conservation: also skip the trending scan and write at most 3 other-side cases. Critical, exhausted, unconfigured:
 * no paid X Intents calls, so the run is skipped.
 */
export function modePolicy(mode: OperatingMode): ModePolicy {
  switch (mode) {
    case 'normal': return { paidAllowed: true, scanGroups: ['markets', 'world', 'trending'], maxCounterCases: null, backfill: true };
    case 'efficient': return { paidAllowed: true, scanGroups: ['markets', 'world', 'trending'], maxCounterCases: null, backfill: false };
    case 'conservation': return { paidAllowed: true, scanGroups: ['markets', 'world'], maxCounterCases: 3, backfill: false };
    default: return { paidAllowed: false, scanGroups: [], maxCounterCases: 0, backfill: false };
  }
}

/**
 * Most this run may spend: what is left of today's X Intents budget divided by the runs left today (UTC), so the day
 * is not spent early; the last run may use the rest. Capped by X_INTENTS_MAX_COST_PER_RUN_USD. Null when neither a
 * daily nor a per-run limit exists (the monthly and shared limits still apply through the mode and reservations).
 */
export function runAllowance(c: BudgetConfig, s: SpendSummary, now: Date, intervalHours: number): number | null {
  let allowance: number | null = null;
  if (c.dailyUsd !== null) {
    const dayEnd = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    const hoursLeft = Math.max(0, (dayEnd - now.getTime()) / 3_600_000);
    const runsLeft = Math.max(1, Math.ceil(hoursLeft / Math.max(0.25, intervalHours)));
    allowance = Math.max(0, c.dailyUsd - s.xIntentsDay) / runsLeft;
  }
  if (c.maxPerRunUsd !== null) allowance = allowance === null ? c.maxPerRunUsd : Math.min(allowance, c.maxPerRunUsd);
  return allowance === null ? null : Math.max(0, allowance);
}
