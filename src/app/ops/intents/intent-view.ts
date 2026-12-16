/**
 * Pure helpers for the X Intents review page and its API: request validation, deadline handling, and grouping the
 * list into the sections the operator sees. Safe on client and server.
 */
import { isDraftExpired } from '@/lib/x-intents-rules';
import type { IntentKind, XIntent } from '@/lib/x-intents-types';

export type IntentDecision = 'approved' | 'rejected';
export type IntentEditInput = { question?: string; rule?: string; ifUnclear?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isIntentId = (id: string): boolean => UUID.test(id);

/** Longest accepted text per editable field. */
export const EDIT_LIMITS: Record<keyof IntentEditInput, number> = { question: 300, rule: 1000, ifUnclear: 1000 };

export type ParsedDecision = { ok: true; decision: IntentDecision; edits: IntentEditInput; acknowledgeConflict?: true } | { ok: false; error: string };

/** Source-check verdicts that say the draft would settle against something else: approval needs explicit review. */
const CONFLICT_VERDICTS: Record<string, string> = {
  schedule_mismatch: 'schedule mismatch', before_close: 'published before trading closes',
  indicator_mismatch: 'indicator mismatch', reference_period_mismatch: 'reference period mismatch',
};

/**
 * Independent audit, phase 11: settlement conflicts the Stage C source check or the settlement checklist found. An approval of such a
 * draft is refused unless the operator acknowledges it (acknowledgeConflict). Unknown or partial checks are not conflicts.
 */
export function settlementConflicts(intent: Pick<XIntent, 'evidence'>): string[] {
  const out: string[] = [];
  const check = intent.evidence?.shadow?.sourceCheck;
  const label = check?.status === 'done' ? CONFLICT_VERDICTS[check.value.verdict] : undefined;
  if (check?.status === 'done' && label) out.push(`source check: ${label}: ${check.value.reasons.join('; ')}`);
  // The settlement checklist's structured conflicts, kept by the quality score as "settlement: ..." hard rejections.
  // The "(web check)" line repeats the source check above.
  for (const r of intent.evidence?.quality?.hardRejections ?? []) {
    if (r.startsWith('settlement: ') && !r.endsWith('(web check)')) out.push(`settlement checklist: ${r.slice('settlement: '.length)}`);
  }
  return out;
}

/** `{ decision, edits? }` from the review page. Edits are only kept on an approval. */
export function parseDecideBody(body: unknown): ParsedDecision {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Body must be a JSON object' };
  const { decision, edits, acknowledgeConflict } = body as { decision?: unknown; edits?: unknown; acknowledgeConflict?: unknown };
  if (decision !== 'approved' && decision !== 'rejected') return { ok: false, error: 'decision must be "approved" or "rejected"' };
  const ack = decision === 'approved' && acknowledgeConflict === true ? { acknowledgeConflict: true as const } : {};
  if (edits === undefined || edits === null) return { ok: true, decision, edits: {}, ...ack };
  if (typeof edits !== 'object' || Array.isArray(edits)) return { ok: false, error: 'edits must be an object' };
  const out: IntentEditInput = {};
  for (const [key, value] of Object.entries(edits as Record<string, unknown>)) {
    if (!(key in EDIT_LIMITS)) return { ok: false, error: `${key} cannot be edited` };
    const field = key as keyof IntentEditInput;
    if (typeof value !== 'string') return { ok: false, error: `${key} must be text` };
    const text = value.trim();
    if (!text) return { ok: false, error: `${key} cannot be empty` };
    if (text.length > EDIT_LIMITS[field]) return { ok: false, error: `${key} is longer than ${EDIT_LIMITS[field]} characters` };
    out[field] = text;
  }
  return { ok: true, decision, edits: decision === 'approved' ? out : {}, ...ack };
}

export const PRICE_EDIT_REFUSAL = 'Price wording cannot be edited; reject it and let the next scan redraft it.';
export const LADDER_EDIT_REFUSAL = 'Ladder wording cannot be edited; reject it if a step is wrong.';

/** Why these approval edits are refused outright for this intent, or null. Price question/rule and ladder steps are fixed. */
export function editRefusal(intent: Pick<XIntent, 'kind' | 'ladderId'>, edits: IntentEditInput): string | null {
  if (!Object.keys(edits).length) return null;
  if (intent.ladderId) return LADDER_EDIT_REFUSAL;
  if (intent.kind === 'price' && (edits.question !== undefined || edits.rule !== undefined)) return PRICE_EDIT_REFUSAL;
  return null;
}

/** The stored row with the operator's edits laid over it, for re-validation. */
export function applyEdits(intent: XIntent, edits: IntentEditInput): XIntent {
  return { ...intent, ...edits };
}

/** The deadline in ms: the exact UTC time when set, else the end of the UTC day. */
export function deadlineAt(i: Pick<XIntent, 'deadline' | 'deadlineTime'>): number {
  return i.deadlineTime ? Date.parse(i.deadlineTime) : Date.parse(`${i.deadline}T23:59:59Z`);
}

/** One card: a single intent, or every step of a ladder. */
export type IntentCardGroup = { key: string; ladderId: string | null; steps: XIntent[] };

function groupByLadder(list: XIntent[]): IntentCardGroup[] {
  const groups: IntentCardGroup[] = [];
  const byLadder = new Map<string, IntentCardGroup>();
  for (const i of list) {
    if (!i.ladderId) { groups.push({ key: i.id, ladderId: null, steps: [i] }); continue; }
    const existing = byLadder.get(i.ladderId);
    if (existing) { existing.steps.push(i); continue; }
    const g: IntentCardGroup = { key: `ladder:${i.ladderId}`, ladderId: i.ladderId, steps: [i] };
    byLadder.set(i.ladderId, g);
    groups.push(g);
  }
  for (const g of groups) g.steps.sort((a, b) => (a.ladderStep ?? 0) - (b.ladderStep ?? 0));
  return groups;
}

const maxHeat = (g: IntentCardGroup) => Math.max(...g.steps.map((s) => s.heat));

export type OrganizedIntents = {
  waiting: IntentCardGroup[];
  approved: IntentCardGroup[];
  published: IntentCardGroup[];
  /** Rejected, expired (including drafts past 12 h the job has not marked yet) and failed. */
  closed: XIntent[];
};

export function organizeIntents(list: XIntent[], now: Date = new Date()): OrganizedIntents {
  const fresh = (i: XIntent) => i.status === 'draft' && !isDraftExpired(i.createdAt, now);
  return {
    waiting: groupByLadder(list.filter(fresh)).sort((a, b) => maxHeat(b) - maxHeat(a)),
    approved: groupByLadder(list.filter((i) => i.status === 'approved')),
    published: groupByLadder(list.filter((i) => i.status === 'published')),
    closed: list.filter((i) => (i.status === 'draft' && !fresh(i)) || ['rejected', 'expired', 'failed'].includes(i.status)),
  };
}

const MANUAL_KINDS: readonly IntentKind[] = ['event', 'word_watch'];

/** Published event and word_watch intents past their deadline: the operator checks the source and proposes by hand. */
export function awaitingProposal(list: XIntent[], now: Date = new Date()): XIntent[] {
  return list.filter((i) => i.status === 'published' && MANUAL_KINDS.includes(i.kind) && deadlineAt(i) < now.getTime());
}
