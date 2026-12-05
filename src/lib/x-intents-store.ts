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
export async function insertIntentDrafts(chainId: number, drafts: NewIntentDraft[]): Promise<XIntent[]> {
  const stored: XIntent[] = [];
  for (const d of drafts) {
    const rows = await getSql()`insert into x_intents (id, chain_id, status, grp, kind, category, ladder_id, ladder_step, topic,
        question, rule, if_unclear, deadline, deadline_time, source_name, source_url, symbol, threshold, watch_word, heat, heat_flags,
        peak_heat, x_lean, approx_posts, venue, counter_case, citations, model)
      values (${randomUUID()}, ${chainId}, 'draft', ${d.group}, ${d.kind}, ${d.category}, ${d.ladderId}, ${d.ladderStep}, ${d.topic},
        ${d.question}, ${d.rule}, ${d.ifUnclear}, ${d.deadline}, ${d.deadlineTime}, ${d.sourceName}, ${d.sourceUrl}, ${d.symbol},
        ${d.threshold}, ${d.watchWord}, ${d.heat}, ${JSON.stringify(d.heatFlags)}::jsonb, ${d.heat}, ${d.xLean}, ${d.approxPosts},
        ${d.venue ? JSON.stringify(d.venue) : null}::jsonb, ${d.counterCase}, ${JSON.stringify(d.citations)}::jsonb, ${d.model})
      on conflict do nothing returning *`;
    stored.push(...rows.map(toIntent));
  }
  return stored;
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

/** Only an approved row can become published. */
export async function markIntentPublished(chainId: number, id: string, marketId: string): Promise<boolean> {
  const rows = await getSql()`update x_intents set status = 'published', published_market_id = ${marketId}, error = null
    where chain_id = ${chainId} and id = ${id} and status = 'approved' returning id`;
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

/** Lowercase questions that are live on this chain (draft, approved, published), for duplicate checks. */
export async function liveIntentQuestions(chainId: number): Promise<string[]> {
  const rows = await getSql()`select lower(question) as q from x_intents
    where chain_id = ${chainId} and status in ('draft', 'approved', 'published')`;
  return rows.map((r) => String(r.q));
}
