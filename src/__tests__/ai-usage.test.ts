import { describe, expect, it } from 'vitest';
import {
  attemptCost, budgetConfig, estimateFor, estimateFromUsage, redactSecrets, modePolicy, operatingMode, parseXaiUsage, runAllowance, XAI_PRICING,
  type BudgetConfig, type SpendSummary,
} from '@/lib/ai-usage';
import type { XaiUsageEvent } from '@/lib/xai';

const event = (over: Partial<XaiUsageEvent> = {}): XaiUsageEvent => ({
  outcome: 'ok', status: 200, usage: null, responseId: 'r1', model: 'grok-4.7', keySlot: 'main', durationMs: 900, error: null, ...over,
});

describe('parseXaiUsage: tolerant of the field names xAI documents', () => {
  it('reads the billed cost in ticks (1 USD = 1e10 ticks), tokens, X posts, profiles and web searches', () => {
    const u = parseXaiUsage({
      input_tokens: 12_000, output_tokens: 800, input_tokens_details: { cached_tokens: 2_000 }, output_tokens_details: { reasoning_tokens: 300 },
      cost_in_usd_ticks: 37_756_000, server_side_tool_usage: { SERVER_SIDE_TOOL_X_SEARCH: 3, SERVER_SIDE_TOOL_WEB_SEARCH: 2 },
      server_side_tool_usage_details: { x_posts_fetched: 45, x_users_fetched: 2 },
    })!;
    expect(u).toMatchObject({ inputTokens: 12_000, outputTokens: 800, cachedTokens: 2_000, reasoningTokens: 300, xPosts: 45, xProfiles: 2, webSearches: 2 });
    expect(u.billedUsd).toBeCloseTo(0.0037756, 10);
  });

  it('accepts the chat-style names and leaves missing parts null, never 0', () => {
    const u = parseXaiUsage({ prompt_tokens: 100, completion_tokens: 20, cached_prompt_text_tokens: 10 })!;
    expect(u).toMatchObject({ inputTokens: 100, outputTokens: 20, cachedTokens: 10, billedUsd: null, xPosts: null, webSearches: null });
    expect(parseXaiUsage(null)).toBeNull();
    expect(parseXaiUsage('oops')).toBeNull();
    expect(parseXaiUsage({ cost_in_usd_ticks: -5 })!.billedUsd).toBeNull();
  });
});

describe('estimateFromUsage: the published grok-4.7 rates', () => {
  it('prices uncached input, cached input, output, X posts, profiles and web searches', () => {
    const usd = estimateFromUsage({
      inputTokens: 100_000, cachedTokens: 20_000, outputTokens: 10_000, reasoningTokens: null,
      xPosts: 1_000, xProfiles: 100, webSearches: 10, billedUsd: null,
    });
    // 80k × $2/M + 20k × $0.50/M + 10k × $6/M + 1000 posts × $0.005 + 100 profiles × $0.01 + 10 searches × $0.005
    expect(usd).toBeCloseTo(0.16 + 0.01 + 0.06 + 5 + 1 + 0.05, 6);
    expect(XAI_PRICING.source).toMatch(/2026-12-12/);
  });

  it('uses the long-context rates for a prompt of 200k tokens or more', () => {
    const usd = estimateFromUsage({ inputTokens: 200_000, cachedTokens: 0, outputTokens: 0, reasoningTokens: null, xPosts: null, xProfiles: null, webSearches: null, billedUsd: null });
    expect(usd).toBeCloseTo(0.8, 6);
  });
});

describe('attemptCost: what one HTTP attempt counts as', () => {
  it('takes the billed cost when xAI reports it', () => {
    expect(attemptCost(event({ usage: { cost_in_usd_ticks: 5_000_000_000 } }), 2)).toEqual({ usd: 0.5, source: 'billed', status: 'settled' });
  });

  it('estimates from tokens when no cost is reported, and falls back to the reservation estimate when nothing is', () => {
    expect(attemptCost(event({ usage: { input_tokens: 100_000, output_tokens: 0 } }), 2)).toEqual({ usd: 0.2, source: 'estimated', status: 'settled' });
    expect(attemptCost(event({ usage: null }), 1.5)).toEqual({ usd: 1.5, source: 'estimated', status: 'unreconciled' });
  });

  it('counts a refused request (bad key, no credits, rate limit) as free, and a server error as unknown', () => {
    for (const status of [400, 401, 402, 403, 429]) {
      expect(attemptCost(event({ outcome: 'http_error', status }), 2)).toEqual({ usd: 0, source: 'none', status: 'failed' });
    }
    expect(attemptCost(event({ outcome: 'http_error', status: 503 }), 2)).toEqual({ usd: 0, source: 'unknown', status: 'failed' });
  });

  it('keeps the estimate for a timeout or dropped connection, which may still have been billed', () => {
    expect(attemptCost(event({ outcome: 'aborted', status: null }), 1.2)).toEqual({ usd: 1.2, source: 'estimated', status: 'unreconciled' });
    expect(attemptCost(event({ outcome: 'network_error', status: null }), 1.2)).toEqual({ usd: 1.2, source: 'estimated', status: 'unreconciled' });
  });
});

const cfg = (over: Partial<BudgetConfig> = {}): BudgetConfig => ({ ...budgetConfig({}), enforce: true, ...over });
const spend = (over: Partial<SpendSummary> = {}): SpendSummary => ({
  xIntentsDay: 0, xIntentsMonth: 0, globalDay: 0, globalMonth: 0, sinceBalance: 0, ...over,
});

describe('budgetConfig', () => {
  it('is off by default, with no budgets (never a made-up figure) and a 10% reserve', () => {
    const c = budgetConfig({});
    expect(c).toMatchObject({ enforce: false, dailyUsd: null, monthlyUsd: null, maxPerRunUsd: null, maxPerCandidateUsd: null,
      globalDailyUsd: null, globalMonthlyUsd: null, balanceUsd: null, reservePercent: 10 });
  });

  it('reads the X_INTENTS_* and AI_* settings and ignores junk', () => {
    const c = budgetConfig({
      X_INTENTS_BUDGET_ENFORCE: 'true', X_INTENTS_DAILY_BUDGET_USD: '3', X_INTENTS_MONTHLY_BUDGET_USD: '50',
      X_INTENTS_MAX_COST_PER_RUN_USD: '2.5', X_INTENTS_MAX_COST_PER_CANDIDATE_USD: 'abc', AI_DAILY_BUDGET_USD: '8',
      X_INTENTS_CREDIT_RESERVE_PERCENT: '95', XAI_CREDIT_BALANCE_USD: '20', XAI_CREDIT_BALANCE_AT: '2026-12-13',
    });
    expect(c).toMatchObject({ enforce: true, dailyUsd: 3, monthlyUsd: 50, maxPerRunUsd: 2.5, maxPerCandidateUsd: null, globalDailyUsd: 8,
      reservePercent: 90, balanceUsd: 20, balanceAt: '2026-12-13T00:00:00.000Z' });
  });
});

describe('budgetConfig: an entered balance needs its date', () => {
  it('ignores a balance with no date or an unreadable one, since spend since then cannot be counted', () => {
    expect(budgetConfig({ XAI_CREDIT_BALANCE_USD: '20' })).toMatchObject({ balanceUsd: null, balanceAt: null });
    expect(budgetConfig({ XAI_CREDIT_BALANCE_USD: '20', XAI_CREDIT_BALANCE_AT: 'soon' })).toMatchObject({ balanceUsd: null, balanceAt: null });
  });
});

describe('operatingMode: the most restrictive budget decides', () => {
  it('is unconfigured, not unlimited, when enforcement is on and no budget is set', () => {
    expect(operatingMode(cfg(), spend()).mode).toBe('unconfigured');
  });

  it('moves through the modes as the remaining share falls', () => {
    const at = (used: number) => operatingMode(cfg({ dailyUsd: 10 }), spend({ xIntentsDay: used })).mode;
    expect([at(0), at(5), at(5.01), at(7.6), at(9.05), at(10), at(12)])
      .toEqual(['normal', 'normal', 'efficient', 'conservation', 'critical', 'exhausted', 'exhausted']);
  });

  it('keeps the reserve of a shared budget for other features', () => {
    // Global $10 with a 10% reserve: X Intents may use $9. $8.5 used by everyone leaves 0.5/9 ≈ 5.6%.
    const m = operatingMode(cfg({ globalDailyUsd: 10 }), spend({ globalDay: 8.5 }));
    expect(m.mode).toBe('critical');
    expect(m.limiting).toBe('shared daily AI budget');
  });

  it('names the limit that decided it, and counts an entered balance from its date', () => {
    const m = operatingMode(cfg({ dailyUsd: 10, monthlyUsd: 40, balanceUsd: 20, balanceAt: '2026-12-01T00:00:00.000Z' }),
      spend({ xIntentsDay: 1, xIntentsMonth: 25, sinceBalance: 16 }));
    expect(m.limiting).toBe('xAI balance you entered');
    // Balance $20 less the 10% reserve leaves $18 for X Intents; $16 spent since then leaves 2/18 ≈ 11%.
    expect(m.mode).toBe('conservation');
  });
});

describe('modePolicy: only the knobs the job has today', () => {
  it('scans everything in normal mode and stops optional work as money runs low', () => {
    expect(modePolicy('normal')).toEqual({ paidAllowed: true, scanGroups: ['markets', 'world', 'trending'], maxCounterCases: null, backfill: true });
    expect(modePolicy('efficient')).toMatchObject({ paidAllowed: true, backfill: false });
    expect(modePolicy('conservation')).toEqual({ paidAllowed: true, scanGroups: ['markets', 'world'], maxCounterCases: 3, backfill: false });
    for (const m of ['critical', 'exhausted', 'unconfigured'] as const) expect(modePolicy(m).paidAllowed).toBe(false);
  });
});

describe('runAllowance: spread the day over the runs left', () => {
  it('gives each run its share of what is left today, and the last run all of it', () => {
    const c = cfg({ dailyUsd: 12 });
    expect(runAllowance(c, spend(), new Date('2026-12-13T00:30:00Z'), 4)).toBeCloseTo(2, 6); // 6 runs left
    expect(runAllowance(c, spend({ xIntentsDay: 9 }), new Date('2026-12-13T21:00:00Z'), 4)).toBeCloseTo(3, 6); // last run
  });

  it('is capped by the per-run maximum and is never negative', () => {
    expect(runAllowance(cfg({ dailyUsd: 100, maxPerRunUsd: 2.5 }), spend(), new Date('2026-12-13T21:00:00Z'), 4)).toBe(2.5);
    expect(runAllowance(cfg({ dailyUsd: 1 }), spend({ xIntentsDay: 3 }), new Date('2026-12-13T21:00:00Z'), 4)).toBe(0);
  });

  it('is unlimited (null) only when no daily or per-run limit exists', () => {
    expect(runAllowance(cfg({ monthlyUsd: 50 }), spend(), new Date('2026-12-13T12:00:00Z'), 4)).toBeNull();
  });
});

describe('estimateFor: hold enough for a typical call', () => {
  it('uses the default until there are 5 real costs, then the 90th percentile when it is higher', () => {
    expect(estimateFor(2, [5, 5, 5, 5])).toBe(2);
    expect(estimateFor(2, [1, 1.2, 1.1, 0.9, 1.3])).toBe(2);
    expect(estimateFor(2, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBe(9);
    expect(estimateFor(0.25, [0.3, 0.31, 0.32, 0.33, Number.NaN, -1, 0.35])).toBe(0.35);
  });
});

describe('redactSecrets: no key text reaches the ledger or the dashboard', () => {
  it('masks xAI keys, bearer tokens and key-like strings in provider errors', () => {
    expect(redactSecrets('API error 400: Incorrect API key provided: xai-AbC123***xyz9. See console.x.ai'))
      .toBe('API error 400: Incorrect API key provided: xai-[redacted]. See console.x.ai');
    expect(redactSecrets('Authorization: Bearer abc.def-ghi')).toBe('Authorization: Bearer [redacted]');
    expect(redactSecrets('token sk-live_0123456789abcdefghij rejected')).toBe('token [redacted] rejected');
    expect(redactSecrets('API error 503: busy')).toBe('API error 503: busy');
  });
});
