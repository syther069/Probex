/**
 * AI usage ledger in Postgres (migration 017). Server-only. Recording never throws: a missing table (017 not applied)
 * or a database error only loses the record, never the user's request. Reservations are atomic: an advisory lock plus
 * one conditional insert, so two runs cannot both take the last of a budget.
 */
import { randomUUID } from 'node:crypto';
import { getSql } from '@/lib/db';
import { attemptCost, parseXaiUsage, type SpendSummary } from '@/lib/ai-usage';
import type { XaiUsageEvent } from '@/lib/xai';

/** Every feature that calls a paid AI provider, with its priority (1 most important, plan 15.12). */
export const FEATURE_PRIORITY = {
  'event-evidence': 1,
  'grok-agent': 2,
  'x-pulse': 2,
  'evidence-pack': 2,
  'price-move': 2,
  'ask-grok': 3,
  'x-intents.counter-case': 4,
  'x-intents.scan': 5,
  'trend-draft': 5,
} as const;
export type UsageFeature = keyof typeof FEATURE_PRIORITY;

const missingTable = (error: unknown) => (error as { code?: string })?.code === '42P01';

/** Migration 017 is applied. */
export async function usageLedgerReady(): Promise<boolean> {
  try {
    const rows = await getSql()`select to_regclass('ai_usage') is not null as ok`;
    return Boolean(rows[0]?.ok);
  } catch {
    return false;
  }
}

export type AttemptInput = {
  feature: UsageFeature;
  event: XaiUsageEvent;
  /** The estimate held for this call; a timeout or dropped connection is counted at this figure. */
  estimateUsd?: number;
  chainId?: number | null;
  runId?: string | null;
  reservationId?: string | null;
};

/** Records one HTTP attempt. A response already recorded (same response id) is not counted twice. Never throws. */
export async function recordAttempt(input: AttemptInput): Promise<void> {
  if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL) return; // no database here (tests, local scripts)
  const { event } = input;
  const cost = attemptCost(event, input.estimateUsd ?? 0);
  const u = parseXaiUsage(event.usage);
  try {
    await getSql()`insert into ai_usage (id, kind, provider, feature, priority, chain_id, run_id, reservation_id, status, cost_usd,
        cost_source, model, key_slot, outcome, http_status, input_tokens, output_tokens, cached_tokens, reasoning_tokens, x_posts,
        x_profiles, web_searches, usage, response_id, duration_ms, error)
      values (${randomUUID()}, 'attempt', 'xai', ${input.feature}, ${FEATURE_PRIORITY[input.feature]}, ${input.chainId ?? null},
        ${input.runId ?? null}, ${input.reservationId ?? null}, ${cost.status}, ${cost.usd}, ${cost.source}, ${event.model},
        ${event.keySlot}, ${event.outcome}, ${event.status}, ${u?.inputTokens ?? null}, ${u?.outputTokens ?? null},
        ${u?.cachedTokens ?? null}, ${u?.reasoningTokens ?? null}, ${u?.xPosts ?? null}, ${u?.xProfiles ?? null},
        ${u?.webSearches ?? null}, ${event.usage === null || event.usage === undefined ? null : JSON.stringify(event.usage)}::jsonb,
        ${event.responseId}, ${Math.max(0, Math.round(event.durationMs))}, ${event.error?.slice(0, 300) ?? null})
      on conflict (response_id) where response_id is not null do nothing`;
  } catch (error) {
    if (!missingTable(error)) console.warn('ai usage record failed:', error instanceof Error ? error.message : error);
  }
}

/** A reporter for one feature, ready to pass as `onUsage`. */
export function usageReporter(feature: UsageFeature, extra: Omit<AttemptInput, 'feature' | 'event'> = {}) {
  return (event: XaiUsageEvent) => recordAttempt({ ...extra, feature, event });
}

/** Limits a reservation must fit inside, in USD; null means that limit is not configured. */
export type ReserveLimits = {
  xIntentsDaily: number | null;
  xIntentsMonthly: number | null;
  globalDaily: number | null;
  globalMonthly: number | null;
  balance: number | null;
  balanceAt: string | null;
};

/**
 * Holds `estimateUsd` for one paid call if it fits every configured limit, counting all money already spent or held.
 * Atomic across runs and processes (advisory lock, then one conditional insert).
 */
export async function reserve(input: {
  feature: UsageFeature; estimateUsd: number; limits: ReserveLimits; chainId?: number | null; runId?: string | null;
}): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
  const id = randomUUID();
  const est = Math.max(0, input.estimateUsd);
  const l = input.limits;
  const sql = getSql();
  const [, rows] = await sql.transaction([
    sql`select pg_advisory_xact_lock(hashtext('ai-usage-budget'))`,
    sql`insert into ai_usage (id, kind, provider, feature, priority, chain_id, run_id, status, reserved_usd, cost_source)
      select ${id}, 'reservation', 'xai', ${input.feature}, ${FEATURE_PRIORITY[input.feature]}, ${input.chainId ?? null},
        ${input.runId ?? null}, 'reserved', ${est}, 'estimated'
      where (${l.xIntentsDaily}::float8 is null or (select coalesce(sum(case when kind = 'attempt' then cost_usd
            when status in ('reserved', 'unreconciled') then reserved_usd else 0 end), 0) from ai_usage
          where feature like 'x-intents.%' and created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC')
          + ${est} <= ${l.xIntentsDaily}::float8)
        and (${l.xIntentsMonthly}::float8 is null or (select coalesce(sum(case when kind = 'attempt' then cost_usd
            when status in ('reserved', 'unreconciled') then reserved_usd else 0 end), 0) from ai_usage
          where feature like 'x-intents.%' and created_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC')
          + ${est} <= ${l.xIntentsMonthly}::float8)
        and (${l.globalDaily}::float8 is null or (select coalesce(sum(case when kind = 'attempt' then cost_usd
            when status in ('reserved', 'unreconciled') then reserved_usd else 0 end), 0) from ai_usage
          where created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC')
          + ${est} <= ${l.globalDaily}::float8)
        and (${l.globalMonthly}::float8 is null or (select coalesce(sum(case when kind = 'attempt' then cost_usd
            when status in ('reserved', 'unreconciled') then reserved_usd else 0 end), 0) from ai_usage
          where created_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC')
          + ${est} <= ${l.globalMonthly}::float8)
        and (${l.balance}::float8 is null or (select coalesce(sum(case when kind = 'attempt' then cost_usd
            when status in ('reserved', 'unreconciled') then reserved_usd else 0 end), 0) from ai_usage
          where created_at >= ${l.balanceAt}::timestamptz)
          + ${est} <= ${l.balance}::float8)
      returning id`,
  ]) as Record<string, unknown>[][];
  return rows.length ? { ok: true, id: String(rows[0].id) } : { ok: false, reason: `$${est.toFixed(2)} would pass a budget limit` };
}

/** Ends a hold once its call is over: the call's attempts now carry its cost. */
export async function release(id: string): Promise<void> {
  await getSql()`update ai_usage set status = 'released' where id = ${id} and kind = 'reservation' and status = 'reserved'`;
}

/**
 * Holds older than `minutes` belong to a run that died before releasing them. One whose call recorded an attempt is
 * released (the attempt carries the cost); one with no attempt stays counted at its estimate, as unreconciled, since
 * the call may still have been billed. Returns how many were still open.
 */
export async function markStaleReservations(minutes = 60): Promise<number> {
  const rows = await getSql()`update ai_usage r set status = case when exists (select 1 from ai_usage a
        where a.kind = 'attempt' and a.reservation_id = r.id) then 'released' else 'unreconciled' end
    where r.kind = 'reservation' and r.status = 'reserved' and r.created_at < now() - make_interval(mins => ${Math.max(1, Math.round(minutes))})
    returning r.id`;
  return rows.length;
}

/** Money already counted (attempts plus open holds) for the budget checks. */
export async function spendSummary(balanceAt: string | null): Promise<SpendSummary> {
  const rows = await getSql()`select
      coalesce(sum(m) filter (where xi and created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'), 0) as xi_day,
      coalesce(sum(m) filter (where xi and in_month), 0) as xi_month,
      coalesce(sum(m) filter (where created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'), 0) as all_day,
      coalesce(sum(m) filter (where in_month), 0) as all_month,
      coalesce(sum(m) filter (where ${balanceAt}::timestamptz is not null and created_at >= ${balanceAt}::timestamptz), 0) as since_balance
    from (select created_at, feature like 'x-intents.%' as xi,
        created_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC' as in_month,
        case when kind = 'attempt' then cost_usd when status in ('reserved', 'unreconciled') then reserved_usd else 0 end as m
      from ai_usage
      where created_at >= least(date_trunc('month', now() at time zone 'UTC') at time zone 'UTC', coalesce(${balanceAt}::timestamptz, now()))) t`;
  const r = rows[0] ?? {};
  return {
    xIntentsDay: Number(r.xi_day ?? 0), xIntentsMonth: Number(r.xi_month ?? 0), globalDay: Number(r.all_day ?? 0),
    globalMonth: Number(r.all_month ?? 0), sinceBalance: Number(r.since_balance ?? 0),
  };
}

/** Recent settled costs of one feature, newest first, for calibrating estimates from real bills. */
export async function recentCosts(feature: UsageFeature, limit = 20): Promise<number[]> {
  const rows = await getSql()`select cost_usd from ai_usage
    where kind = 'attempt' and feature = ${feature} and status = 'settled' and cost_source in ('billed', 'estimated')
    order by created_at desc limit ${Math.max(1, Math.min(200, limit))}`;
  return rows.map((r) => Number(r.cost_usd));
}
