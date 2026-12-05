import { randomUUID } from 'node:crypto';
import { getSql } from '@/lib/db';
import type {
  HeatFlag, IntentCategory, IntentCitation, IntentGroup, IntentKind, IntentStatus, NewIntentDraft, VenueMatch, XIntent,
} from '@/lib/x-intents-types';

/**
 * X Intents store: the x_intents table (migration 014). Every function takes the chain id first and every
 * statement is scoped to it, so testnet and mainnet rows never mix. Drafts expire 12 h after they are stored.
 */

const nullableNumber = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const nullableString = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => new Date(v as string | Date).toISOString();
const nullableIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

export function toIntent(r: Record<string, unknown>): XIntent {
  return {
    id: String(r.id),
    chainId: Number(r.chain_id),
    status: r.status as IntentStatus,
    group: r.grp as IntentGroup,
    kind: r.kind as IntentKind,
    category: r.category as IntentCategory,
    ladderId: nullableString(r.ladder_id),
    ladderStep: nullableNumber(r.ladder_step),
    topic: String(r.topic),
    question: String(r.question),
    rule: String(r.rule),
    ifUnclear: String(r.if_unclear),
    deadline: String(r.deadline),
    deadlineTime: nullableIso(r.deadline_time),
    sourceName: String(r.source_name),
    sourceUrl: String(r.source_url),
    symbol: nullableString(r.symbol),
    threshold: nullableNumber(r.threshold),
    watchWord: nullableString(r.watch_word),
    heat: Number(r.heat),
    heatFlags: (r.heat_flags ?? []) as HeatFlag[],
    peakHeat: Number(r.peak_heat),
    xLean: Number(r.x_lean),
    approxPosts: Number(r.approx_posts),
    venue: (r.venue ?? null) as VenueMatch | null,
    counterCase: nullableString(r.counter_case),
    citations: (r.citations ?? []) as IntentCitation[],
    model: String(r.model),
    createdAt: iso(r.created_at),
    decidedAt: nullableIso(r.decided_at),
    publishedMarketId: nullableString(r.published_market_id),
    error: nullableString(r.error),
  };
}

/** Store new drafts as status 'draft'. A question already live on this chain is skipped (unique index). */
/** Grok's post counts are estimates ("5B" parses to 5e9): keep them a non-negative safe integer for the bigint column. */
const safeCount = (n: number) => (Number.isFinite(n) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(n))) : 0);

/** Stores a batch of drafts in one transaction: all of them (minus live duplicates, skipped by the index) or none. */
export async function insertIntentDrafts(chainId: number, drafts: NewIntentDraft[]): Promise<XIntent[]> {
  if (!drafts.length) return [];
  const sql = getSql();
  const results = await sql.transaction(drafts.map((d) => sql`insert into x_intents (id, chain_id, status, grp, kind, category, ladder_id, ladder_step, topic,
        question, rule, if_unclear, deadline, deadline_time, source_name, source_url, symbol, threshold, watch_word, heat, heat_flags,
        peak_heat, x_lean, approx_posts, venue, counter_case, citations, model)
      values (${randomUUID()}, ${chainId}, 'draft', ${d.group}, ${d.kind}, ${d.category}, ${d.ladderId}, ${d.ladderStep}, ${d.topic},
        ${d.question}, ${d.rule}, ${d.ifUnclear}, ${d.deadline}, ${d.deadlineTime}, ${d.sourceName}, ${d.sourceUrl}, ${d.symbol},
        ${d.threshold}, ${d.watchWord}, ${d.heat}, ${JSON.stringify(d.heatFlags)}::jsonb, ${d.heat}, ${d.xLean}, ${safeCount(d.approxPosts)},
        ${d.venue ? JSON.stringify(d.venue) : null}::jsonb, ${d.counterCase}, ${JSON.stringify(d.citations)}::jsonb, ${d.model})
      on conflict do nothing returning *`));
  return results.flatMap((rows) => (rows as Record<string, unknown>[]).map(toIntent));
}

/** Newest first, optionally one status only. */
export async function listIntents(chainId: number, opts: { status?: IntentStatus; limit: number }): Promise<XIntent[]> {
  const limit = Math.max(1, Math.min(500, Math.floor(opts.limit)));
  const rows = opts.status
    ? await getSql()`select * from x_intents where chain_id = ${chainId} and status = ${opts.status}
        order by created_at desc, ladder_id, ladder_step limit ${limit}`
    : await getSql()`select * from x_intents where chain_id = ${chainId}
        order by created_at desc, ladder_id, ladder_step limit ${limit}`;
  return rows.map(toIntent);
}

export type IntentEdits = { question?: string; rule?: string; ifUnclear?: string };

/**
 * Approve or reject a fresh draft (under 12 h). A ladder is decided as one unit: every row with the same ladder_id
 * moves together. Wording edits apply only to the row with this id. Returns the number of rows changed.
 */
export async function decideIntent(
  chainId: number, id: string, decision: 'approved' | 'rejected', edits: IntentEdits = {},
): Promise<number> {
  const question = edits.question ?? null;
  const rule = edits.rule ?? null;
  const ifUnclear = edits.ifUnclear ?? null;
  const rows = await getSql()`update x_intents set status = ${decision}, decided_at = now(),
      question = case when id = ${id} then coalesce(${question}, question) else question end,
      rule = case when id = ${id} then coalesce(${rule}, rule) else rule end,
      if_unclear = case when id = ${id} then coalesce(${ifUnclear}, if_unclear) else if_unclear end
    where chain_id = ${chainId} and status = 'draft' and created_at > now() - interval '12 hours'
      and (id = ${id} or (ladder_id is not null
        and ladder_id = (select ladder_id from x_intents where chain_id = ${chainId} and id = ${id})))
    returning id`;
  return rows.length;
}

/** Approved, not yet published, oldest decision first; ladder steps in order. */
export async function approvedIntentsToPublish(chainId: number, limit: number): Promise<XIntent[]> {
  const rows = await getSql()`select * from x_intents where chain_id = ${chainId} and status = 'approved'
    order by decided_at asc, ladder_id, ladder_step limit ${limit}`;
  return rows.map(toIntent);
}

/**
 * An approved row becomes published. A failed row can too: an overlapping publish run may have marked it failed after
 * its own createMarkets reverted on the duplicate market id, while this run's transaction created the market.
 */
export async function markIntentPublished(chainId: number, id: string, marketId: string): Promise<boolean> {
  const rows = await getSql()`update x_intents set status = 'published', published_market_id = ${marketId}, error = null
    where chain_id = ${chainId} and id = ${id} and status in ('approved', 'failed') returning id`;
  return rows.length > 0;
}

/** Only an approved row can fail to publish. The error is trimmed to 300 characters. */
export async function markIntentFailed(chainId: number, id: string, error: string): Promise<boolean> {
  const rows = await getSql()`update x_intents set status = 'failed', error = ${error.slice(0, 300)}
    where chain_id = ${chainId} and id = ${id} and status = 'approved' returning id`;
  return rows.length > 0;
}

/** Drafts not decided within 12 h become expired. Returns how many. */
export async function expireOldDrafts(chainId: number): Promise<number> {
  const rows = await getSql()`update x_intents set status = 'expired'
    where chain_id = ${chainId} and status = 'draft' and created_at <= now() - interval '12 hours' returning id`;
  return rows.length;
}

/** Re-score an intent. peak_heat only ever goes up. */
export async function updateHeat(chainId: number, id: string, heat: number, flags: HeatFlag[]): Promise<boolean> {
  const rows = await getSql()`update x_intents set heat = ${heat}, heat_flags = ${JSON.stringify(flags)}::jsonb,
      peak_heat = greatest(peak_heat, ${heat})
    where chain_id = ${chainId} and id = ${id} returning id`;
  return rows.length > 0;
}

/** One intent on this chain, or null. */
export async function getIntent(chainId: number, id: string): Promise<XIntent | null> {
  const rows = await getSql()`select * from x_intents where chain_id = ${chainId} and id = ${id} limit 1`;
  return rows.length ? toIntent(rows[0]) : null;
}

/** Lowercase questions that are live on this chain (draft, approved, published), for duplicate checks. */
export async function liveIntentQuestions(chainId: number): Promise<string[]> {
  const rows = await getSql()`select lower(question) as q from x_intents
    where chain_id = ${chainId} and status in ('draft', 'approved', 'published')`;
  return rows.map((r) => String(r.q));
}

// ---------------------------------------------------------------------------------------------------------------
// Job runs (x_intents_runs, T5): interval guard, daily Grok call cap and a log of each run.

export type IntentRunSummary = { grokCalls: number; drafted: number; rejected: unknown[]; errors: string[] };

/**
 * Starts a run unless one started on this chain within the interval. Returns the run id, or null when another run won.
 * Two statements in one transaction: a per-chain advisory lock first, so a second caller waits for the first to commit
 * and its insert (a new snapshot under READ COMMITTED) then sees that run. A single insert ... where not exists is not
 * enough on its own: two of them can both see no recent run and both insert. Not tested against a real Postgres.
 */
export async function startRun(chainId: number, minIntervalHours: number, plannedCalls: number): Promise<string | null> {
  const id = randomUUID();
  const seconds = Math.max(0, Math.round(minIntervalHours * 3600));
  const sql = getSql();
  const [, rows] = await sql.transaction([
    sql`select pg_advisory_xact_lock(hashtext(${`x-intents:${chainId}`}))`,
    sql`insert into x_intents_runs (id, chain_id, grok_calls)
      select ${id}, ${chainId}, ${Math.max(0, Math.floor(plannedCalls))}
      where not exists (select 1 from x_intents_runs where chain_id = ${chainId}
        and started_at > now() - make_interval(secs => ${seconds}))
      returning id`,
  ]) as Record<string, unknown>[][];
  return rows.length ? String(rows[0].id) : null;
}

/** Record how a run ended. */
export async function finishRun(chainId: number, id: string, summary: IntentRunSummary): Promise<void> {
  await getSql()`update x_intents_runs set finished_at = now(), grok_calls = ${Math.max(0, Math.floor(summary.grokCalls))},
      drafted = ${Math.max(0, Math.floor(summary.drafted))}, rejected = ${JSON.stringify(summary.rejected)}::jsonb,
      errors = ${JSON.stringify(summary.errors.map((e) => e.slice(0, 300)))}::jsonb
    where chain_id = ${chainId} and id = ${id}`;
}

/** When the last run on this chain started (ISO), or null. */
export async function lastRunStartedAt(chainId: number): Promise<string | null> {
  const rows = await getSql()`select max(started_at) as started_at from x_intents_runs where chain_id = ${chainId}`;
  return nullableIso(rows[0]?.started_at);
}

/** Grok calls made (or planned by runs in progress) on this chain since 00:00 UTC today. */
export async function grokCallsToday(chainId: number): Promise<number> {
  const rows = await getSql()`select coalesce(sum(grok_calls), 0) as calls from x_intents_runs
    where chain_id = ${chainId} and started_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`;
  return Number(rows[0]?.calls ?? 0);
}

export type LiveIntentHeat = { id: string; topic: string; question: string; heat: number; heatFlags: HeatFlag[] };

/** Approved and published intents on this chain, for re-scoring heat (spec idea 8). */
export async function liveIntentsForRescore(chainId: number): Promise<LiveIntentHeat[]> {
  const rows = await getSql()`select id, topic, question, heat, heat_flags from x_intents
    where chain_id = ${chainId} and status in ('approved', 'published')`;
  return rows.map((r) => ({
    id: String(r.id), topic: String(r.topic), question: String(r.question), heat: Number(r.heat),
    heatFlags: (r.heat_flags ?? []) as HeatFlag[],
  }));
}

/**
 * Fresh drafts (under 12 h) still without a counter-case, hottest first with coordinated ones last, so a later run can
 * fill what an earlier run had no time or call budget for.
 */
export async function draftsMissingCounterCase(chainId: number, limit: number): Promise<XIntent[]> {
  const n = Math.max(0, Math.min(50, Math.floor(limit)));
  if (n === 0) return [];
  const rows = await getSql()`select * from x_intents where chain_id = ${chainId} and status = 'draft' and counter_case is null
      and created_at > now() - interval '12 hours'
    order by (heat_flags @> '["coordinated"]'::jsonb) asc, heat desc, created_at asc limit ${n}`;
  return rows.map(toIntent);
}

/** Store a counter-case on a draft that has none yet. `citations` replaces the row's list (pass the merged list). */
export async function setCounterCase(chainId: number, id: string, text: string, citations: IntentCitation[]): Promise<boolean> {
  const rows = await getSql()`update x_intents set counter_case = ${text}, citations = ${JSON.stringify(citations)}::jsonb
    where chain_id = ${chainId} and id = ${id} and status = 'draft' and counter_case is null returning id`;
  return rows.length > 0;
}
