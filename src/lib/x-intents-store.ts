import { randomUUID } from 'node:crypto';
import { getSql } from '@/lib/db';
import type {
  ActivityState, HeatFlag, HeatPoint, IntentCategory, IntentCitation, IntentEvidence, IntentGroup, IntentKind, IntentStatus, LeanState,
  NewIntentDraft, VenueMatch, XIntent,
} from '@/lib/x-intents-types';
import type { ShadowEvidence } from '@/lib/x-intents-shadow';
import { CLAIM_TTL_MS, MAX_ATTEMPTS, MAX_CLAIMS, newResearch, type ResearchState } from '@/lib/x-intents-research';

/**
 * X Intents store: the x_intents table (migration 014). Every function takes the chain id first and every
 * statement is scoped to it, so testnet and mainnet rows never mix. Drafts expire 12 h after they are stored.
 */

const nullableNumber = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const nullableString = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => new Date(v as string | Date).toISOString();
const nullableIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

/** At most this many heat readings are kept per intent. */
export const HEAT_HISTORY_LIMIT = 20;

const LEAN_STATES = new Set<LeanState>(['available', 'insufficient', 'unknown', 'unavailable', 'stale']);
const ACTIVITY_STATES = new Set<ActivityState>(['active', 'cooling', 'awaiting_update', 'stale', 'unknown']);

/**
 * The lean and its state. Rows from before migration 016 have no state: a stored 0.5 was the old fallback for "Grok gave
 * no lean" and cannot be told apart from a real 50/50, so it reads as unknown; any other stored number reads as available.
 */
export function leanOf(r: Record<string, unknown>): { xLean: number | null; xLeanState: LeanState } {
  const value = r.x_lean === null || r.x_lean === undefined ? null : Number(r.x_lean);
  const lean = value !== null && Number.isFinite(value) ? value : null;
  const state = typeof r.x_lean_state === 'string' && LEAN_STATES.has(r.x_lean_state as LeanState) ? r.x_lean_state as LeanState : null;
  if (state) return { xLean: lean, xLeanState: state };
  if (lean === null || lean === 0.5) return { xLean: null, xLeanState: 'unknown' };
  return { xLean: lean, xLeanState: 'available' };
}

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
    ...leanOf(r),
    approxPosts: Number(r.approx_posts),
    venue: (r.venue ?? null) as VenueMatch | null,
    counterCase: nullableString(r.counter_case),
    citations: (r.citations ?? []) as IntentCitation[],
    counterCitations: (r.counter_citations ?? []) as IntentCitation[],
    evidence: (r.evidence && typeof r.evidence === 'object' ? r.evidence : null) as IntentEvidence | null,
    activityState: typeof r.activity_state === 'string' && ACTIVITY_STATES.has(r.activity_state as ActivityState) ? r.activity_state as ActivityState : null,
    lastObservedAt: nullableIso(r.last_observed_at),
    lastVerifiedAt: nullableIso(r.last_verified_at),
    lastVerifyFailedAt: nullableIso(r.last_verify_failed_at),
    heatHistory: Array.isArray(r.heat_history) ? r.heat_history as HeatPoint[] : [],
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

/**
 * Stores a batch of drafts in one transaction: all of them (minus live duplicates, skipped by the index) or none.
 * Needs migration 016 (the job checks xIntentsSchemaReady first). A new draft starts active, observed and verified now.
 */
export async function insertIntentDrafts(chainId: number, drafts: NewIntentDraft[], now: Date = new Date()): Promise<XIntent[]> {
  if (!drafts.length) return [];
  const sql = getSql();
  const at = now.toISOString();
  const results = await sql.transaction(drafts.map((d) => sql`insert into x_intents (id, chain_id, status, grp, kind, category, ladder_id, ladder_step, topic,
        question, rule, if_unclear, deadline, deadline_time, source_name, source_url, symbol, threshold, watch_word, heat, heat_flags,
        peak_heat, x_lean, x_lean_state, approx_posts, venue, counter_case, citations, counter_citations, evidence, activity_state,
        last_observed_at, last_verified_at, heat_history, model)
      values (${randomUUID()}, ${chainId}, 'draft', ${d.group}, ${d.kind}, ${d.category}, ${d.ladderId}, ${d.ladderStep}, ${d.topic},
        ${d.question}, ${d.rule}, ${d.ifUnclear}, ${d.deadline}, ${d.deadlineTime}, ${d.sourceName}, ${d.sourceUrl}, ${d.symbol},
        ${d.threshold}, ${d.watchWord}, ${d.heat}, ${JSON.stringify(d.heatFlags)}::jsonb, ${d.heat}, ${d.xLean}, ${d.xLeanState},
        ${safeCount(d.approxPosts)}, ${d.venue ? JSON.stringify(d.venue) : null}::jsonb, ${d.counterCase}, ${JSON.stringify(d.citations)}::jsonb,
        ${JSON.stringify(d.counterCitations)}::jsonb, ${d.evidence ? JSON.stringify(d.evidence) : null}::jsonb, 'active', ${at}, ${at},
        ${JSON.stringify([{ at, heat: d.heat }])}::jsonb, ${d.model})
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
 * moves together, and only while every one of them is still a fresh draft (one statement, so never in part). Wording edits apply only to the row with this id. Returns the number of rows changed.
 */
export async function decideIntent(
  chainId: number, id: string, decision: 'approved' | 'rejected', edits: IntentEdits = {},
): Promise<number> {
  const question = edits.question ?? null;
  const rule = edits.rule ?? null;
  const ifUnclear = edits.ifUnclear ?? null;
  // An edited row's stored score was computed for the old wording: the edit time marks it out of date on the review page.
  const edited = question !== null || rule !== null || ifUnclear !== null;
  const rows = await getSql()`update x_intents set status = ${decision}, decided_at = now(),
      evidence = case when id = ${id} and ${edited}::boolean and evidence is not null then evidence || jsonb_build_object('editedAt', now()) else evidence end,
      question = case when id = ${id} then coalesce(${question}, question) else question end,
      rule = case when id = ${id} then coalesce(${rule}, rule) else rule end,
      if_unclear = case when id = ${id} then coalesce(${ifUnclear}, if_unclear) else if_unclear end
    where chain_id = ${chainId} and status = 'draft' and created_at > now() - interval '12 hours'
      and (id = ${id} or (ladder_id is not null
        and ladder_id = (select ladder_id from x_intents where chain_id = ${chainId} and id = ${id})))
      and not exists (select 1 from x_intents o where o.chain_id = ${chainId} and o.ladder_id is not null
        and o.ladder_id = x_intents.ladder_id and (o.status <> 'draft' or o.created_at <= now() - interval '12 hours'))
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
 * Every step of a publish unit becomes published in one statement (pre-live audit 1.2), each with its own market id.
 * A failed row can become published too: an overlapping publish run may have marked it failed after its own createMarkets
 * reverted on the duplicate market id, while this run's transaction created the market. Returns the rows changed.
 */
export async function markIntentsPublished(chainId: number, entries: { intentId: string; marketId: string }[]): Promise<number> {
  if (!entries.length) return 0;
  const rows = await getSql()`update x_intents x set status = 'published', published_market_id = v.market_id, error = null
    from unnest(${entries.map((e) => e.intentId)}::text[], ${entries.map((e) => e.marketId)}::text[]) as v(id, market_id)
    where x.chain_id = ${chainId} and x.id::text = v.id and x.status in ('approved', 'failed') returning x.id`;
  return rows.length;
}

/** Every step of a publish unit fails in one statement (approved rows only). The error is trimmed to 300 characters. */
export async function markIntentsFailed(chainId: number, ids: string[], error: string): Promise<number> {
  if (!ids.length) return 0;
  const rows = await getSql()`update x_intents set status = 'failed', error = ${error.slice(0, 300)}
    where chain_id = ${chainId} and id::text = any(${ids}::text[]) and status = 'approved' returning id`;
  return rows.length;
}

/** Every stored row of these ladders, any status, keyed by ladder id: the publish plan checks a ladder is whole. */
export async function ladderMembers(chainId: number, ladderIds: string[]): Promise<Map<string, { id: string; ladderStep: number | null; status: string }[]>> {
  const out = new Map<string, { id: string; ladderStep: number | null; status: string }[]>();
  if (!ladderIds.length) return out;
  const rows = await getSql()`select id, ladder_id, ladder_step, status from x_intents
    where chain_id = ${chainId} and ladder_id::text = any(${ladderIds}::text[]) order by ladder_id, ladder_step`;
  for (const r of rows) {
    const key = String(r.ladder_id);
    out.set(key, [...(out.get(key) ?? []), { id: String(r.id), ladderStep: r.ladder_step === null ? null : Number(r.ladder_step), status: String(r.status) }]);
  }
  return out;
}

/**
 * Steps that fail with their own reasons (a ladder with a duplicate step), in one statement. Approved rows only; each
 * error is trimmed to 300 characters. Returns the rows changed.
 */
export async function markIntentsFailedEach(chainId: number, entries: { intentId: string; error: string }[]): Promise<number> {
  if (!entries.length) return 0;
  const rows = await getSql()`update x_intents x set status = 'failed', error = v.error
    from unnest(${entries.map((e) => e.intentId)}::text[], ${entries.map((e) => e.error.slice(0, 300))}::text[]) as v(id, error)
    where x.chain_id = ${chainId} and x.id::text = v.id and x.status = 'approved' returning x.id`;
  return rows.length;
}

/** Drafts not decided within 12 h become expired. Returns how many. */
export async function expireOldDrafts(chainId: number): Promise<number> {
  const rows = await getSql()`update x_intents set status = 'expired'
    where chain_id = ${chainId} and status = 'draft' and created_at <= now() - interval '12 hours' returning id`;
  return rows.length;
}

/**
 * A scan saw the intent's topic again (plan 1.5): new heat and flags, peak_heat only ever goes up, observed and verified
 * now, and the reading appended to the history (callers pass the trimmed history).
 */
export async function recordObservation(
  chainId: number, id: string, o: { heat: number; flags: HeatFlag[]; state: ActivityState; at: string; history: HeatPoint[] },
): Promise<boolean> {
  const rows = await getSql()`update x_intents set heat = ${o.heat}, heat_flags = ${JSON.stringify(o.flags)}::jsonb,
      peak_heat = greatest(peak_heat, ${o.heat}), activity_state = ${o.state}, last_observed_at = ${o.at}, last_verified_at = ${o.at},
      heat_history = ${JSON.stringify(o.history.slice(-HEAT_HISTORY_LIMIT))}::jsonb
    where chain_id = ${chainId} and id = ${id} returning id`;
  return rows.length > 0;
}

/**
 * The topic was not seen (state awaiting_update or stale), or its group's scan failed (failed: true, state unknown).
 * Heat is left as it was; only the state and, on a failure, last_verify_failed_at change.
 */
export async function recordActivityState(
  chainId: number, id: string, state: ActivityState, failedAt: string | null, verifiedAt: string | null = null,
): Promise<boolean> {
  const rows = await getSql()`update x_intents set activity_state = ${state},
      last_verify_failed_at = coalesce(${failedAt}::timestamptz, last_verify_failed_at),
      last_verified_at = coalesce(${verifiedAt}::timestamptz, last_verified_at)
    where chain_id = ${chainId} and id = ${id} returning id`;
  return rows.length > 0;
}

/** Migration 016 is applied: the columns Stage A writes exist. The job refuses to run without them. */
export async function xIntentsSchemaReady(): Promise<boolean> {
  const rows = await getSql()`select count(*)::int as n from information_schema.columns
    where table_schema = current_schema() and table_name = 'x_intents' and column_name in ('x_lean_state', 'evidence', 'counter_citations', 'activity_state', 'heat_history')`;
  return Number(rows[0]?.n ?? 0) === 5;
}

/** One intent on this chain, or null. */
export async function getIntent(chainId: number, id: string): Promise<XIntent | null> {
  const rows = await getSql()`select * from x_intents where chain_id = ${chainId} and id = ${id} limit 1`;
  return rows.length ? toIntent(rows[0]) : null;
}

/** Every step of one ladder on this chain, in step order (approval checks each step's settlement conflicts). */
export async function ladderSteps(chainId: number, ladderId: string): Promise<XIntent[]> {
  const rows = await getSql()`select * from x_intents where chain_id = ${chainId} and ladder_id = ${ladderId} order by ladder_step`;
  return rows.map(toIntent);
}

/** Lowercase questions that are live on this chain (draft, approved, published), for duplicate checks. */
export async function liveIntentQuestions(chainId: number): Promise<string[]> {
  const rows = await getSql()`select lower(question) as q from x_intents
    where chain_id = ${chainId} and status in ('draft', 'approved', 'published')`;
  return rows.map((r) => String(r.q));
}

/** Draft, approved and published price intents on this chain, for the live rule against identical price markets. */
export async function livePriceIntents(chainId: number): Promise<XIntent[]> {
  const rows = await getSql()`select * from x_intents where chain_id = ${chainId} and kind = 'price' and status in ('draft', 'approved', 'published') order by created_at desc limit 1000`;
  return rows.map(toIntent);
}

/**
 * Intents to compare new drafts against (equivalent-market check, spec 2.5): every draft, approved and published row,
 * plus any row decided (or, undecided, created) within `sinceDays`: recent rejections, expiries, failures. Read-only, newest first, bounded.
 */
export async function intentsForEquivalence(chainId: number, sinceDays: number): Promise<XIntent[]> {
  const rows = await getSql()`select * from x_intents where chain_id = ${chainId} and (status in ('draft', 'approved', 'published') or coalesce(decided_at, created_at) > now() - ${Math.max(0, Math.floor(sinceDays))}::int * interval '1 day') order by created_at desc limit 500`;
  return rows.map(toIntent);
}

// ---------------------------------------------------------------------------------------------------------------
// Job runs (x_intents_runs, T5): interval guard, daily Grok call cap and a log of each run.

export type IntentRunSummary = { grokCalls: number; drafted: number; rejected: unknown[]; errors: string[] };

/**
 * Starts a run unless one started on this chain within the interval. Returns the run id, or null when another run won.
 * Two statements in one transaction: a per-chain advisory lock first, so a second caller waits for the first to commit
 * and its insert (a new snapshot under READ COMMITTED) then sees that run. A single insert ... where not exists is not
 * enough on its own: two of them can both see no recent run and both insert. Not tested against a real Postgres.
 * The row starts at 0 calls: each attempt takes its slot itself (takeGrokSlot), so nothing is counted twice.
 */
export async function startRun(chainId: number, minIntervalHours: number): Promise<string | null> {
  const id = randomUUID();
  const seconds = Math.max(0, Math.round(minIntervalHours * 3600));
  const sql = getSql();
  const [, rows] = await sql.transaction([
    sql`select pg_advisory_xact_lock(hashtext(${`x-intents:${chainId}`}))`,
    sql`insert into x_intents_runs (id, chain_id, grok_calls)
      select ${id}, ${chainId}, 0
      where not exists (select 1 from x_intents_runs where chain_id = ${chainId} and id not like 'day:%'
        and started_at > now() - make_interval(secs => ${seconds}))
      returning id`,
  ]) as Record<string, unknown>[][];
  return rows.length ? String(rows[0].id) : null;
}

/** Record how a run ended. The call count is left alone: takeGrokSlot and giveBackGrokSlot keep it. */
export async function finishRun(chainId: number, id: string, summary: IntentRunSummary): Promise<void> {
  await getSql()`update x_intents_runs set finished_at = now(),
      drafted = ${Math.max(0, Math.floor(summary.drafted))}, rejected = ${JSON.stringify(summary.rejected)}::jsonb,
      errors = ${JSON.stringify(summary.errors.map((e) => e.slice(0, 300)))}::jsonb
    where chain_id = ${chainId} and id = ${id}`;
}

/**
 * Independent audit, phase 6: takes one slot of the daily Grok call cap for an attempt about to be sent, counted on the
 * run row `runId`. The cap check and the count are one statement under the chain's advisory lock, so overlapping passes
 * (a scan and an enrich pass, or two enrich passes) can never take the last slot twice. False: the cap is used up, or
 * the run row is gone; nothing may be sent. Counted before the request goes out, so a pass that dies still counts it.
 * Not tested against a real Postgres.
 */
export async function takeGrokSlot(chainId: number, runId: string, dailyCap: number): Promise<boolean> {
  const sql = getSql();
  const [, rows] = await sql.transaction([
    sql`select pg_advisory_xact_lock(hashtext(${`x-intents:${chainId}`}))`,
    sql`update x_intents_runs set grok_calls = grok_calls + 1 where chain_id = ${chainId} and id = ${runId}
      and (select coalesce(sum(grok_calls), 0) from x_intents_runs where chain_id = ${chainId}
        and started_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc') < ${Math.max(0, Math.floor(dailyCap))}
      returning id`,
  ]) as Record<string, unknown>[][];
  return rows.length > 0;
}

/** Gives a slot back: the attempt it was taken for was refused before anything was sent (no hold, or out of time). */
export async function giveBackGrokSlot(chainId: number, runId: string): Promise<boolean> {
  const rows = await getSql()`update x_intents_runs set grok_calls = greatest(0, grok_calls - 1) where chain_id = ${chainId} and id = ${runId} returning id`;
  return rows.length > 0;
}

export type ScanRun = { id: string; startedAt: string; finishedAt: string | null };

/**
 * The day row that counts an enrich pass's calls on a later UTC day than its scan (research deferred across midnight).
 * Its id starts with "day:", so no run listing, interval guard or report treats it as a scan; it starts at 00:00 UTC, so
 * the daily call cap (takeGrokSlot, grokCallsToday) counts it on the day the calls are made. No migration: an
 * ordinary x_intents_runs row.
 */
export const dayRowId = (chainId: number, day: string) => `day:${chainId}:${day}`;

/** Creates today's day row if missing (true once it exists). `day` is YYYY-MM-DD (UTC). */
export async function openDayRow(chainId: number, day: string): Promise<boolean> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const start = `${day}T00:00:00.000Z`;
  await getSql()`insert into x_intents_runs (id, chain_id, started_at, finished_at, grok_calls)
    values (${dayRowId(chainId, day)}, ${chainId}, ${start}, ${start}, 0) on conflict (id) do nothing`;
  return true;
}

/** Scan runs started since `since`, newest first (day rows left out): the enrich pass looks for unfinished research. */
export async function recentRuns(chainId: number, since: string): Promise<ScanRun[]> {
  const rows = await getSql()`select id, started_at, finished_at from x_intents_runs
    where chain_id = ${chainId} and id not like 'day:%' and started_at >= ${since} order by started_at desc limit 12`;
  return rows.map((r) => ({ id: String(r.id), startedAt: iso(r.started_at), finishedAt: nullableIso(r.finished_at) }));
}

/** Enrich pass: the scan run `id` on this chain, or the newest run when no id is given (finishedAt null while it runs). */
export async function latestRun(chainId: number, id?: string | null): Promise<ScanRun | null> {
  const rows = id
    ? await getSql()`select id, started_at, finished_at from x_intents_runs where chain_id = ${chainId} and id::text = ${id} limit 1`
    : await getSql()`select id, started_at, finished_at from x_intents_runs where chain_id = ${chainId} and id not like 'day:%' order by started_at desc limit 1`;
  const r = rows[0];
  return r ? { id: String(r.id), startedAt: iso(r.started_at), finishedAt: nullableIso(r.finished_at) } : null;
}

/**
 * Enrich pass: every row the scan run stored, whatever its status now (so the shortlist drawn from them stays the same
 * when the operator decides one). Rows of evidence version 2 carry their scan run id; older rows are matched by the
 * time they were stored, inside the run.
 */
export async function scanRunDrafts(chainId: number, run: { id: string; startedAt: string; finishedAt: string }): Promise<XIntent[]> {
  const rows = await getSql()`select * from x_intents where chain_id = ${chainId} and evidence is not null
      and (evidence->>'scanRunId' = ${run.id}
        or (evidence->>'scanRunId' is null and created_at >= ${run.startedAt} and created_at <= ${run.finishedAt}))
    order by created_at`;
  return rows.map(toIntent);
}

export type ResearchClaim = { claimId: string; passId: string; scanRunId: string; at: string };

/**
 * Independent audit, phase 4: leases these drafts for research, atomically, in one conditional update. A row is taken
 * only while it is a fresh draft and its research is free: never claimed; or waiting (pending, partly done, deferred,
 * a retry that is due) with attempts left; or held by a lease that has expired (its worker died). An older row marked
 * by the one-time claim (evidence.enrich) with no Stage C evidence counts as free once that mark is older than a lease.
 * Two overlapping passes never both get a row: the second waits on the row lock, then sees the new lease.
 * Not tested against a real Postgres.
 */
export async function claimResearch(chainId: number, ids: string[], claim: ResearchClaim): Promise<XIntent[]> {
  if (!ids.length) return [];
  const expires = new Date(Date.parse(claim.at) + CLAIM_TTL_MS).toISOString();
  const leaseCutoff = new Date(Date.parse(claim.at) - CLAIM_TTL_MS).toISOString();
  const fresh = JSON.stringify(newResearch(claim.scanRunId, claim.at));
  const lease = JSON.stringify({ state: 'claimed', claimId: claim.claimId, runId: claim.passId, claimedAt: claim.at, claimExpiresAt: expires, updatedAt: claim.at });
  const rows = await getSql()`update x_intents
    set evidence = jsonb_set(evidence, '{research}', coalesce(evidence->'research', ${fresh}::jsonb) || ${lease}::jsonb
      || jsonb_build_object('claims', coalesce((evidence->'research'->>'claims')::int, 0) + 1))
    where chain_id = ${chainId} and id::text = any(${ids}::text[]) and status = 'draft' and evidence is not null
      and created_at > now() - interval '12 hours'
      and coalesce((evidence->'research'->>'claims')::int, 0) < ${MAX_CLAIMS}
      and (
        (evidence->'research' is null and (evidence->'enrich' is null
          or (evidence->'shadow' is null and (evidence->'enrich'->>'claimedAt')::timestamptz <= ${leaseCutoff}::timestamptz)))
        or (evidence->'research'->>'state' in ('pending', 'partially_completed', 'deferred_budget', 'deferred_time', 'retryable_failure')
          and coalesce((evidence->'research'->>'attempts')::int, 0) < ${MAX_ATTEMPTS}
          and coalesce((evidence->'research'->>'nextEligibleAt')::timestamptz, '-infinity'::timestamptz) <= ${claim.at}::timestamptz)
        or (evidence->'research'->>'state' in ('claimed', 'processing')
          and (evidence->'research'->>'claimExpiresAt')::timestamptz <= ${claim.at}::timestamptz)
      )
    returning *`;
  return rows.map(toIntent);
}

/**
 * Writes a draft's research state (and, when given, its Stage C evidence) only while this claim still holds it and
 * it is still a draft: a worker whose lease expired and was taken over writes nothing. Used after every paid step (the
 * lease kept) and at the end of a pass (the lease released). False: the claim was lost, or the draft was decided.
 */
export async function saveResearch(chainId: number, id: string, claimId: string, research: ResearchState, shadow: ShadowEvidence | null = null): Promise<boolean> {
  const patch = JSON.stringify(shadow ? { research, shadow } : { research });
  const rows = await getSql()`update x_intents set evidence = evidence || ${patch}::jsonb
    where chain_id = ${chainId} and id = ${id} and status = 'draft' and evidence is not null
      and evidence->'research'->>'claimId' = ${claimId}
    returning id`;
  return rows.length > 0;
}

/** When the last run on this chain started (ISO), or null. */
export async function lastRunStartedAt(chainId: number): Promise<string | null> {
  const rows = await getSql()`select max(started_at) as started_at from x_intents_runs where chain_id = ${chainId} and id not like 'day:%'`;
  return nullableIso(rows[0]?.started_at);
}

/** Grok calls made (or planned by runs in progress) on this chain since 00:00 UTC today. */
export async function grokCallsToday(chainId: number): Promise<number> {
  const rows = await getSql()`select coalesce(sum(grok_calls), 0) as calls from x_intents_runs
    where chain_id = ${chainId} and started_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`;
  return Number(rows[0]?.calls ?? 0);
}

export type LiveIntentHeat = {
  id: string; group: IntentGroup; topic: string; question: string; heat: number; peakHeat: number; heatFlags: HeatFlag[];
  /** Last scan that saw it; older rows fall back to when they were created. */
  lastObservedAt: string; heatHistory: HeatPoint[];
  /** For the targeted recheck (optional so older callers still type-check). */
  status?: 'approved' | 'published';
  lastVerifiedAt?: string | null;
  lastVerifyFailedAt?: string | null;
  /** When the outcome closes (deadline time, else the end of the deadline day, UTC); null when unreadable. */
  closesAt?: string | null;
  /** The published market's state in the index (OPEN, CLOSED, RESOLVED, VOIDED); null when not published or not indexed. */
  marketState?: string | null;
};

/** The intent's close: its deadline time, else the end of its deadline day (UTC), as x-intents-rules deadlineMs. */
function closesAtOf(deadline: unknown, deadlineTime: unknown): string | null {
  const at = deadlineTime ? Date.parse(String(deadlineTime instanceof Date ? deadlineTime.toISOString() : deadlineTime))
    : /^\d{4}-\d{2}-\d{2}$/.test(String(deadline ?? '')) ? Date.parse(`${String(deadline)}T23:59:59Z`) : Number.NaN;
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

/** Approved and published intents on this chain, for re-scoring heat (spec idea 8, plan 1.5). */
export async function liveIntentsForRescore(chainId: number): Promise<LiveIntentHeat[]> {
  const rows = await getSql()`select x.id, x.grp, x.topic, x.question, x.heat, x.peak_heat, x.heat_flags, x.last_observed_at, x.created_at,
      x.heat_history, x.status, x.last_verified_at, x.last_verify_failed_at, x.kind, x.deadline, x.deadline_time, m.market_state
    from x_intents x
    left join markets_v2 m on m.chain_id = x.chain_id and lower(m.market_id) = lower(x.published_market_id)
    where x.chain_id = ${chainId} and x.status in ('approved', 'published')`;
  return rows.map((r) => ({
    id: String(r.id), group: r.grp as IntentGroup, topic: String(r.topic), question: String(r.question), heat: Number(r.heat),
    peakHeat: Number(r.peak_heat ?? r.heat), heatFlags: (r.heat_flags ?? []) as HeatFlag[],
    lastObservedAt: iso(r.last_observed_at ?? r.created_at),
    heatHistory: Array.isArray(r.heat_history) ? r.heat_history as HeatPoint[] : [],
    status: r.status === 'published' ? 'published' : 'approved',
    lastVerifiedAt: nullableIso(r.last_verified_at), lastVerifyFailedAt: nullableIso(r.last_verify_failed_at),
    closesAt: closesAtOf(r.deadline, r.deadline_time), marketState: r.market_state ? String(r.market_state) : null,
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
  // Counter-case citations are kept apart from discovery citations (plan 1.4, migration 016).
  const rows = await getSql()`update x_intents set counter_case = ${text}, counter_citations = ${JSON.stringify(citations)}::jsonb
    where chain_id = ${chainId} and id = ${id} and status = 'draft' and counter_case is null returning id`;
  return rows.length > 0;
}
