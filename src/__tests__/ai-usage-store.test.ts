import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { XaiUsageEvent } from '@/lib/xai';

const calls: { text: string; values: unknown[] }[] = [];
let results: (Record<string, unknown>[] | Error)[] = [];
vi.mock('@/lib/db', () => ({
  getSql: () => Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ text: strings.join('?').replace(/\s+/g, ' ').trim(), values });
      const next = results.shift() ?? [];
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
    { transaction: (queries: Promise<unknown>[]) => Promise.all(queries) },
  ),
}));

import {
  FEATURE_PRIORITY, markStaleReservations, recentCosts, recordAttempt, release, reserve, spendSummary, usageLedgerReady, usageReport, usageReporter,
} from '@/lib/ai-usage-store';

beforeEach(() => { calls.length = 0; results = []; vi.stubEnv('DATABASE_URL', 'postgres://test'); });

const event = (over: Partial<XaiUsageEvent> = {}): XaiUsageEvent => ({
  outcome: 'ok', status: 200, responseId: 'resp_1', model: 'grok-4.7', keySlot: 'backup', durationMs: 1234.6, error: null,
  usage: { input_tokens: 5000, output_tokens: 400, cost_in_usd_ticks: 120_000_000, server_side_tool_usage_details: { x_posts_fetched: 40 } },
  ...over,
});
const noLimits = { xIntentsDaily: null, xIntentsMonthly: null, globalDaily: null, globalMonthly: null, balance: null, balanceAt: null };

describe('recordAttempt', () => {
  it('stores the billed cost, tokens, posts, key slot and the raw usage, once per response id', async () => {
    await recordAttempt({ feature: 'x-intents.scan', event: event(), estimateUsd: 2, chainId: 5042002, runId: 'run-1', reservationId: 'h1' });
    expect(calls[0].text).toMatch(/insert into ai_usage .* on conflict \(response_id\) where response_id is not null do nothing/);
    const v = calls[0].values;
    expect(v.slice(1, 9)).toEqual(['x-intents.scan', 5, 5042002, 'run-1', 'h1', 'settled', 0.012, 'billed']);
    expect(v).toContain('backup');
    expect(v).toContain(40);
    expect(v).toContain(1235);
    expect(JSON.parse(v[20] as string)).toMatchObject({ cost_in_usd_ticks: 120_000_000 });
  });

  it('counts a timeout at the held estimate, and never throws on a database error', async () => {
    await recordAttempt({ feature: 'x-intents.counter-case', event: event({ outcome: 'aborted', status: null, usage: null, responseId: null }), estimateUsd: 0.3 });
    expect(calls[0].values.slice(6, 9)).toEqual(['unreconciled', 0.3, 'estimated']);
    results = [new Error('connection reset')];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(recordAttempt({ feature: 'ask-grok', event: event() })).resolves.toBeUndefined();
    warn.mockRestore();
  });

  it('before migration 017, stops trying for 5 minutes after the table is found missing (no wait on every Grok call)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2020-01-01T00:00:00Z'));
    results = [Object.assign(new Error('relation "ai_usage" does not exist'), { code: '42P01' })];
    await recordAttempt({ feature: 'ask-grok', event: event() });
    await recordAttempt({ feature: 'ask-grok', event: event() });
    expect(calls).toHaveLength(1);
    vi.setSystemTime(new Date('2020-01-01T00:05:01Z'));
    await recordAttempt({ feature: 'ask-grok', event: event() });
    expect(calls).toHaveLength(2);
    vi.useRealTimers();
  });

  it('does nothing (and warns nothing) where no database is configured, as in tests and local scripts', async () => {
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('POSTGRES_URL', '');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await recordAttempt({ feature: 'ask-grok', event: event() });
    expect(calls).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
    warn.mockRestore();
  });

  it('stores provider errors with any key text masked', async () => {
    await recordAttempt({ feature: 'ask-grok', event: event({ outcome: 'http_error', status: 400, usage: null, responseId: null,
      error: 'API error 400: Incorrect API key provided: xai-AbC123***xyz9' }) });
    expect(calls[0].values.at(-1)).toBe('API error 400: Incorrect API key provided: xai-[redacted]');
  });

  it('gives each feature a reporter with its priority', async () => {
    await usageReporter('ask-grok')(event());
    expect(calls[0].values[1]).toBe('ask-grok');
    expect(calls[0].values[2]).toBe(FEATURE_PRIORITY['ask-grok']);
  });
});

describe('reserve', () => {
  it('takes the advisory lock first, then inserts the hold only where it fits every limit', async () => {
    results = [[], [{ id: 'h1' }]];
    const r = await reserve({ feature: 'x-intents.scan', estimateUsd: 1.8, chainId: 5042002, runId: 'run-1',
      limits: { ...noLimits, xIntentsDaily: 3, globalMonthly: 45, balance: 18, balanceAt: '2026-12-01T00:00:00.000Z' } });
    expect(r.ok).toBe(true);
    expect(calls[0].text).toBe("select pg_advisory_xact_lock(hashtext('ai-usage-budget'))");
    expect(calls[1].text).toMatch(/insert into ai_usage .* select .*'reservation'.*'reserved'.* where .* returning id/);
    expect(calls[1].text).toMatch(/feature like 'x-intents\.%'/);
    expect(calls[1].values).toEqual(expect.arrayContaining([1.8, 3, 45, 18, '2026-12-01T00:00:00.000Z']));
  });

  it('refuses with a reason when the insert found no room, and never holds a negative amount', async () => {
    results = [[], []];
    expect(await reserve({ feature: 'x-intents.scan', estimateUsd: 2, limits: noLimits })).toEqual({ ok: false, reason: '$2.00 would pass a budget limit' });
    results = [[], [{ id: 'h2' }]];
    await reserve({ feature: 'x-intents.scan', estimateUsd: -5, limits: noLimits });
    expect(calls[3].values).toContain(0);
  });
});

describe('reserve: the per-run cap is checked under the same lock (concurrent scan and enrich processes)', () => {
  it('counts everything already spent or held under this run id against runCapUsd in the same insert', async () => {
    results = [[], [{ id: 'h3' }]];
    await reserve({ feature: 'x-intents.debate', estimateUsd: 0.3, chainId: 5042002, runId: 'run-7', limits: { ...noLimits, runCapUsd: 1 } });
    expect(calls[1].text).toMatch(/from ai_usage\s+where run_id = \?\)\s+\+ \? <= \?::float8/);
    expect(calls[1].values).toEqual(expect.arrayContaining(['run-7', 0.3, 1]));
  });

  it('a hold with no run id, or no cap, is not limited by it', async () => {
    results = [[], [{ id: 'h4' }]];
    await reserve({ feature: 'x-intents.scan', estimateUsd: 2, limits: noLimits });
    expect(calls[1].text).toMatch(/::float8 is null or \?::text is null or/);
  });
});

describe('holds and summaries', () => {
  it('closes only an open hold, against its own usage record: released when its attempt was recorded, else unreconciled', async () => {
    await release('h1');
    expect(calls[0].text).toMatch(/set status = case when exists \(select 1 from ai_usage a where a.kind = 'attempt' and a.reservation_id = r.id\) then 'released' else 'unreconciled' end/);
    expect(calls[0].text).toMatch(/where r.id = \? and r.kind = 'reservation' and r.status = 'reserved'/);
  });

  it('closes old holds: released when their call recorded an attempt, otherwise unreconciled and still counted', async () => {
    results = [[{ id: 'a' }, { id: 'b' }]];
    expect(await markStaleReservations(60)).toBe(2);
    expect(calls[0].text).toMatch(/set status = case when exists \(select 1 from ai_usage a where a.kind = 'attempt' and a.reservation_id = r.id\) then 'released' else 'unreconciled' end/);
    expect(calls[0].text).toMatch(/where r.kind = 'reservation' and r.status = 'reserved'/);
  });

  it('sums attempts plus open holds by UTC day and month, X Intents and shared, and since the entered balance', async () => {
    results = [[{ xi_day: '1.5', xi_month: '12', all_day: '2', all_month: '30', since_balance: '9' }]];
    expect(await spendSummary('2026-12-01T00:00:00.000Z')).toEqual({ xIntentsDay: 1.5, xIntentsMonth: 12, globalDay: 2, globalMonth: 30, sinceBalance: 9 });
    expect(calls[0].text).toMatch(/when kind = 'attempt' then cost_usd when status in \('reserved', 'unreconciled'\) then reserved_usd else 0/);
    expect(calls[0].text).toMatch(/xi and in_month/);
  });

  it('reads recent settled costs for calibration and says whether the ledger exists', async () => {
    results = [[{ cost_usd: '0.4' }, { cost_usd: 0.6 }], [{ ok: true }], new Error('down')];
    expect(await recentCosts('x-intents.scan', 5)).toEqual([0.4, 0.6]);
    expect(await usageLedgerReady()).toBe(true);
    expect(await usageLedgerReady()).toBe(false);
  });
});

describe('migration 017: ai_usage', () => {
  const sql = readFileSync(join(process.cwd(), 'db', 'migrations', '017_ai_usage.sql'), 'utf8')
    .split('-- statement').map((s) => s.replace(/^\s*--.*$/gm, '').replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean);

  it('creates the ledger with every column the store writes and checks on the enumerations', () => {
    const table = sql.find((s) => s.startsWith('create table if not exists ai_usage')) ?? '';
    for (const part of ['id text primary key', "kind text not null check (kind in ('attempt', 'reservation'))",
      "status text not null check (status in ('reserved', 'released', 'settled', 'failed', 'unreconciled'))",
      "cost_source text not null check (cost_source in ('billed', 'estimated', 'none', 'unknown'))",
      'reserved_usd double precision not null default 0 check (reserved_usd >= 0)', 'cost_usd double precision not null default 0 check (cost_usd >= 0)',
      "key_slot text check (key_slot in ('main', 'backup'))", 'x_posts integer', 'x_profiles integer', 'web_searches integer', 'usage jsonb',
      'response_id text', 'created_at timestamptz not null default now()']) expect(table).toContain(part);
  });

  it('counts a response once and is additive only', () => {
    expect(sql).toContain('create unique index if not exists ai_usage_response_uniq on ai_usage (response_id) where response_id is not null');
    for (const s of sql) expect(s).not.toMatch(/\b(drop|delete|update|truncate|alter)\b/);
  });
});

describe('usageReport (cost dashboard)', () => {
  it('sums today and this month per feature, billed and estimated apart, plus open holds and recent attempts without error text', async () => {
    results = [
      [{ feature: 'x-intents.scan', priority: 5, attempts_day: '2', billed_day: '3.5', estimated_day: '0.2', unknown_day: '1', failed_day: '0',
        attempts_month: '9', billed_month: '12', estimated_month: '1', unknown_month: '1', failed_month: '2', x_posts_month: '600',
        input_tokens_month: '90000', output_tokens_month: '8000', held_usd: '2', unreconciled_holds: '1' }],
      [{ created_at: new Date('2026-12-13T10:00:00Z'), feature: 'ask-grok', outcome: 'ok', http_status: 200, cost_usd: '0.02', cost_source: 'billed',
        model: 'grok-4.7', key_slot: 'main', x_posts: null, duration_ms: 900, run_id: null }],
    ];
    const r = await usageReport();
    expect(r.features[0]).toEqual({ feature: 'x-intents.scan', priority: 5,
      day: { attempts: 2, billedUsd: 3.5, estimatedUsd: 0.2, unknownAttempts: 1, failedAttempts: 0 },
      month: { attempts: 9, billedUsd: 12, estimatedUsd: 1, unknownAttempts: 1, failedAttempts: 2, xPosts: 600, inputTokens: 90000, outputTokens: 8000 },
      heldUsd: 2, unreconciledHolds: 1 });
    expect(r.recent[0]).toEqual({ at: '2026-12-13T10:00:00.000Z', feature: 'ask-grok', outcome: 'ok', httpStatus: 200, costUsd: 0.02, costSource: 'billed',
      model: 'grok-4.7', keySlot: 'main', xPosts: null, durationMs: 900, runId: null });
    expect(calls[0].text).toMatch(/from ai_usage where created_at >= date_trunc\('month'/);
    expect(calls[1].text).not.toMatch(/\berror\b/);
    expect(calls[1].text).toMatch(/where kind = 'attempt' order by created_at desc limit/);
  });
});
