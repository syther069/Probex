/**
 * AI usage ledger in Postgres (migration 017). Server-only. Recording never throws: a missing table (017 not applied)
 * or a database error only loses the record, never the user's request. Reservations are atomic: an advisory lock plus
 * one conditional insert, so two runs cannot both take the last of a budget.
 */
import { randomUUID } from 'node:crypto';
import { getSql } from '@/lib/db';
import { attemptCost, parseXaiUsage, redactSecrets, type SpendSummary } from '@/lib/ai-usage';
import type { XaiUsageEvent } from '@/lib/xai';
import type { NetworkId } from '@/lib/networks';

/** Every feature that calls a paid AI provider, with its priority (1 most important, plan 15.12). */
export const FEATURE_PRIORITY = {
  'event-evidence': 1,
  'grok-agent': 2,
  'x-pulse': 2,
  'evidence-pack': 2,
  'price-move': 2,
  'ask-grok': 3,
  'x-intents.counter-case': 4,
  'x-intents.debate': 4,
  'x-intents.review': 4,
  'x-intents.source-check': 4,
  'x-intents.baseline': 4,
  'x-intents.recheck': 4,
  'x-intents.scan': 5,
  'trend-draft': 5,
} as const;
export type UsageFeature = keyof typeof FEATURE_PRIORITY;

const missingTable = (error: unknown) => (error as { code?: string })?.code === '42P01';
/** Before migration 017 recording stops for 5 minutes after the table is found missing, so Grok calls do not wait on it. */
const MISSING_RETRY_MS = 5 * 60_000;
let ledgerMissingUntil = 0;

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
  if (Date.now() < ledgerMissingUntil) return;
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
        ${event.responseId}, ${Math.max(0, Math.round(event.durationMs))}, ${event.error ? redactSecrets(event.error).slice(0, 300) : null})
      on conflict (response_id) where response_id is not null do nothing`;
  } catch (error) {
    if (missingTable(error)) ledgerMissingUntil = Date.now() + MISSING_RETRY_MS;
    else console.warn('ai usage record failed:', error instanceof Error ? error.message : error);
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
  /**
   * X_INTENTS_MAX_COST_PER_RUN_USD: what one run id (a scan and its enrich passes) may spend and hold in all. Checked in
   * the same locked insert, so two processes working on one cycle cannot both pass it. Absent or null: no run cap.
   */
  runCapUsd?: number | null;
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
        and (${l.runCapUsd ?? null}::float8 is null or ${input.runId ?? null}::text is null or (select coalesce(sum(case when kind = 'attempt' then cost_usd
            when status in ('reserved', 'unreconciled') then reserved_usd else 0 end), 0) from ai_usage
          where run_id = ${input.runId ?? null})
          + ${est} <= ${l.runCapUsd ?? null}::float8)
      returning id`,
  ]) as Record<string, unknown>[][];
  return rows.length ? { ok: true, id: String(rows[0].id) } : { ok: false, reason: `$${est.toFixed(2)} would pass a budget limit` };
}

/**
 * Ends a hold once its attempt is over, reconciled with its own usage record: released when an attempt carrying this
 * hold's id was recorded (it now holds the cost, billed or estimated), otherwise unreconciled, so the estimate stays
 * counted (the record may have been lost while the attempt was still billed).
 */
export async function release(id: string): Promise<void> {
  await getSql()`update ai_usage r set status = case when exists (select 1 from ai_usage a
        where a.kind = 'attempt' and a.reservation_id = r.id) then 'released' else 'unreconciled' end
    where r.id = ${id} and r.kind = 'reservation' and r.status = 'reserved'`;
}

/**
 * Ends a hold whose attempt was never sent (the caller knows nothing went out, e.g. it ran out of time after taking the
 * hold): released, so it no longer counts. A hold an attempt already used is left to release().
 */
export async function cancelReservation(id: string): Promise<void> {
  await getSql()`update ai_usage r set status = 'released'
    where r.id = ${id} and r.kind = 'reservation' and r.status = 'reserved'
      and not exists (select 1 from ai_usage a where a.kind = 'attempt' and a.reservation_id = r.id)`;
}

/** Spent and still held under one run id (a scan and its enrich passes share the scan's id): attempts plus open holds. */
export async function runSpend(runId: string): Promise<number> {
  const rows = await getSql()`select coalesce(sum(case when kind = 'attempt' then cost_usd
      when status in ('reserved', 'unreconciled') then reserved_usd else 0 end), 0) as usd
    from ai_usage where run_id = ${runId}`;
  return Number(rows[0]?.usd ?? 0);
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

export type FeatureUsage = {
  feature: string;
  priority: number;
  day: { attempts: number; billedUsd: number; estimatedUsd: number; unknownAttempts: number; failedAttempts: number };
  month: {
    attempts: number; billedUsd: number; estimatedUsd: number; unknownAttempts: number; failedAttempts: number;
    xPosts: number; inputTokens: number; outputTokens: number;
  };
  /** Holds still counted (open, or unreconciled after a run died). */
  heldUsd: number;
  unreconciledHolds: number;
};
export type RecentAttempt = {
  at: string; feature: string; outcome: string | null; httpStatus: number | null; costUsd: number; costSource: string;
  model: string | null; keySlot: string | null; xPosts: number | null; durationMs: number | null; runId: string | null;
};

const num = (v: unknown) => Number(v ?? 0) || 0;
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/**
 * This UTC month per feature (today within it), and the latest attempts. Error text is not returned.
 * With a network: that network's database (the owner console's Costs view); without: today's single database.
 */
export async function usageReport(recentLimit = 25, network?: NetworkId): Promise<{ features: FeatureUsage[]; recent: RecentAttempt[] }> {
  const sql = getSql(network);
  const rows = await sql`select feature, max(priority) as priority,
      count(*) filter (where kind = 'attempt' and today) as attempts_day,
      coalesce(sum(cost_usd) filter (where kind = 'attempt' and today and cost_source = 'billed'), 0) as billed_day,
      coalesce(sum(cost_usd) filter (where kind = 'attempt' and today and cost_source = 'estimated'), 0) as estimated_day,
      count(*) filter (where kind = 'attempt' and today and cost_source = 'unknown') as unknown_day,
      count(*) filter (where kind = 'attempt' and today and status = 'failed') as failed_day,
      count(*) filter (where kind = 'attempt') as attempts_month,
      coalesce(sum(cost_usd) filter (where kind = 'attempt' and cost_source = 'billed'), 0) as billed_month,
      coalesce(sum(cost_usd) filter (where kind = 'attempt' and cost_source = 'estimated'), 0) as estimated_month,
      count(*) filter (where kind = 'attempt' and cost_source = 'unknown') as unknown_month,
      count(*) filter (where kind = 'attempt' and status = 'failed') as failed_month,
      coalesce(sum(x_posts) filter (where kind = 'attempt'), 0) as x_posts_month,
      coalesce(sum(input_tokens) filter (where kind = 'attempt'), 0) as input_tokens_month,
      coalesce(sum(output_tokens) filter (where kind = 'attempt'), 0) as output_tokens_month,
      coalesce(sum(reserved_usd) filter (where kind = 'reservation' and status in ('reserved', 'unreconciled')), 0) as held_usd,
      count(*) filter (where kind = 'reservation' and status = 'unreconciled') as unreconciled_holds
    from (select *, created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' as today
      from ai_usage where created_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC') t
    group by feature order by feature`;
  const recent = await sql`select created_at, feature, outcome, http_status, cost_usd, cost_source, model, key_slot, x_posts, duration_ms, run_id
    from ai_usage where kind = 'attempt' order by created_at desc limit ${Math.max(1, Math.min(100, recentLimit))}`;
  return {
    features: rows.map((r) => ({
      feature: String(r.feature), priority: num(r.priority),
      day: { attempts: num(r.attempts_day), billedUsd: num(r.billed_day), estimatedUsd: num(r.estimated_day), unknownAttempts: num(r.unknown_day), failedAttempts: num(r.failed_day) },
      month: {
        attempts: num(r.attempts_month), billedUsd: num(r.billed_month), estimatedUsd: num(r.estimated_month), unknownAttempts: num(r.unknown_month),
        failedAttempts: num(r.failed_month), xPosts: num(r.x_posts_month), inputTokens: num(r.input_tokens_month), outputTokens: num(r.output_tokens_month),
      },
      heldUsd: num(r.held_usd), unreconciledHolds: num(r.unreconciled_holds),
    })),
    recent: recent.map((r) => ({
      at: new Date(r.created_at as string).toISOString(), feature: String(r.feature), outcome: (r.outcome as string | null) ?? null,
      httpStatus: numOrNull(r.http_status), costUsd: num(r.cost_usd), costSource: String(r.cost_source), model: (r.model as string | null) ?? null,
      keySlot: (r.key_slot as string | null) ?? null, xPosts: numOrNull(r.x_posts), durationMs: numOrNull(r.duration_ms), runId: (r.run_id as string | null) ?? null,
    })),
  };
}
