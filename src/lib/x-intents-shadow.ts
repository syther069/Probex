/**
 * X Intents Stage C shadow pipeline (spec phase 20, stage 2): the pure parts. The job shortlists drafts by the shadow
 * quality score, then (X_INTENTS_SHADOW_ENRICH=true) runs the debate extraction, the official-source check and the
 * independent review on the shortlist, samples a 7-day baseline per group, and rescores. Everything is recorded in the
 * draft's evidence for comparison: nothing here drops, reorders or rewrites a draft, and operator approval is unchanged.
 */
import { authorOf, MIN_ARGUMENTS_PER_SIDE, postId, type DebateArgument, type DebateExtraction } from '@/lib/x-intents-debate-assess';
import type { QualityResult } from '@/lib/x-intents-quality';
import type { ReviewDecision } from '@/lib/x-intents-review-assess';

export const SHADOW_VERSION = 'x-intents-shadow-1';

type Env = Record<string, string | undefined>;

export type ShadowConfig = {
  /** X_INTENTS_SHADOW_ENRICH=true with X_INTENTS_QUALITY_SCORE=shadow: paid enrichment of the shortlist. */
  enrich: boolean;
  /** X_INTENTS_SHADOW_SHORTLIST: drafts enriched per run (default 3, at most 10). */
  shortlist: number;
  /** X_INTENTS_RECHECK=true: a targeted search for live intents no scan saw. It writes their activity state. */
  recheck: boolean;
  /**
   * X_INTENTS_ENRICH_PASS=true: the scan leaves the Stage C work above to a separate enrich pass
   * (/api/cron/x-intents?pass=enrich), which enriches the last scan's stored drafts with time of its own.
   */
  enrichPass?: boolean;
};

export function shadowConfig(env: Env = process.env): ShadowConfig {
  const n = Number(env.X_INTENTS_SHADOW_SHORTLIST);
  const shortlist = Number.isInteger(n) && n > 0 ? Math.min(n, 10) : 3;
  return {
    enrich: env.X_INTENTS_SHADOW_ENRICH?.trim().toLowerCase() === 'true' && env.X_INTENTS_QUALITY_SCORE?.trim().toLowerCase() === 'shadow',
    shortlist,
    recheck: env.X_INTENTS_RECHECK?.trim().toLowerCase() === 'true',
    enrichPass: env.X_INTENTS_ENRICH_PASS?.trim().toLowerCase() === 'true',
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Debate checks (spec 3.2)

/** The author handle of an X post URL (shared with the debate parser). */
export { authorOf };

export type Independence = 'verified' | 'not_independent' | 'unverified';
export type SideAuthors = {
  /** API-cited posts on each side and their distinct authors (from the post URLs, not the model's counts). */
  yes: { posts: number; authors: number };
  no: { posts: number; authors: number };
  independence: Independence;
  reasons: string[];
};

/**
 * Distinct authors per side among the posts the API cited. The author is read from the URL the API cited for that post
 * id, never from the URL the model wrote (it could name anyone). Independence is verified only when every such post
 * names its author and each side has at least MIN_ARGUMENTS_PER_SIDE of them; otherwise it stays unverified. The real
 * API cites x.com/i/status/<id> (no author), so today this is unverified unless that changes.
 */
export function sideAuthors(d: Pick<DebateExtraction, 'yesArguments' | 'noArguments'>, apiCitations: { url: string }[]): SideAuthors {
  const citedUrl = new Map<string, string>();
  for (const c of apiCitations) {
    const id = postId(c.url);
    if (id && !citedUrl.has(id)) citedUrl.set(id, c.url);
  }
  const side = (list: DebateArgument[] | null) => {
    const grounded = (list ?? []).filter((a) => a.grounded && a.postUrl);
    const authors = grounded.map((a) => authorOf(citedUrl.get(postId(a.postUrl) ?? '') ?? null));
    return { posts: grounded.length, authors: new Set(authors.filter((a): a is string => a !== null)).size, unknown: authors.some((a) => a === null) };
  };
  const yes = side(d.yesArguments);
  const no = side(d.noArguments);
  const counts = { yes: { posts: yes.posts, authors: yes.authors }, no: { posts: no.posts, authors: no.authors } };
  if (!d.yesArguments || !d.noArguments) return { ...counts, independence: 'unverified', reasons: ['arguments were not reported'] };
  if (yes.unknown || no.unknown) {
    return { ...counts, independence: 'unverified', reasons: ['author identity is not available for every cited post'] };
  }
  const reasons: string[] = [];
  if (yes.authors < MIN_ARGUMENTS_PER_SIDE) reasons.push(`YES arguments come from ${yes.authors} author${yes.authors === 1 ? '' : 's'}`);
  if (no.authors < MIN_ARGUMENTS_PER_SIDE) reasons.push(`NO arguments come from ${no.authors} author${no.authors === 1 ? '' : 's'}`);
  return { ...counts, independence: reasons.length ? 'not_independent' : 'verified', reasons };
}

export type OutcomeSupport = { state: 'model_confirmed' | 'model_denied' | 'not_reported'; note: string };

/** Whether the cited posts argue about this exact outcome: the model's reading, kept apart from anything Probex measured. */
export function outcomeSupport(d: Pick<DebateExtraction, 'matchesQuestion'>): OutcomeSupport {
  const note = 'read by the model; Probex did not read the posts. "Grounded" only means the API cited the post.';
  if (d.matchesQuestion === true) return { state: 'model_confirmed', note };
  if (d.matchesQuestion === false) return { state: 'model_denied', note };
  return { state: 'not_reported', note };
}

// ---------------------------------------------------------------------------------------------------------------
// Shortlists

type Scored = { quality: QualityResult };

/** The drafts worth paying to enrich: no hard rejection, best upper bound first (what the evidence could still earn). */
export function shortlistOf<T extends Scored>(items: T[], n: number): T[] {
  return items
    .filter((i) => !i.quality.hardRejections.length)
    .sort((a, b) => b.quality.upper - a.quality.upper || b.quality.lower - a.quality.lower)
    .slice(0, Math.max(0, n));
}

/**
 * The shadow ranking after enrichment: by the lower bound (what the evidence has shown), then the upper. A hard
 * rejection or a reviewer REJECT goes last. Recorded for comparison only; the stored order is the current ranking.
 */
export function rankShadow<T extends Scored & { review: ReviewDecision | 'INCOMPLETE' | null }>(items: T[]): T[] {
  const demoted = (i: T) => Number(i.quality.hardRejections.length > 0 || i.review === 'REJECT');
  return [...items].sort((a, b) => demoted(a) - demoted(b) || b.quality.lower - a.quality.lower || b.quality.upper - a.quality.upper);
}

// ---------------------------------------------------------------------------------------------------------------
// What is stored (evidence.shadow) and reported (result.shadow)

/** One paid step: its value, or why there is none. A refusal sent no request; a failure did and got no usable answer. */
export type ShadowStep<T> =
  | { status: 'done'; value: T }
  | { status: 'failed'; error: string }
  | { status: 'refused'; reason: string }
  | { status: 'skipped_for_time' }
  | { status: 'not_applicable'; reason: string };

/** What a step's HTTP attempts cost: billed by xAI, estimated from tokens or the hold, or unknown (a 5xx). */
/**
 * `reservedUsd`: the estimate still counted for attempts whose bill is unknown (the hold stays unreconciled), so the
 * per-candidate cap counts them at their estimate. Absent on evidence stored before the independent audit.
 */
export type ResearchCost = { attempts: number; billedUsd: number; estimatedUsd: number; unknownAttempts: number; reservedUsd?: number };
export const noCost = (): ResearchCost => ({ attempts: 0, billedUsd: 0, estimatedUsd: 0, unknownAttempts: 0, reservedUsd: 0 });

export type ShadowEvidence = {
  version: string;
  at: string;
  /** Place in the current ranking (the stored order) and in the shadow ranking of the shortlist, 1-based. */
  currentRank: number;
  shadowRank: number;
  debate: ShadowStep<{
    extraction: import('@/lib/x-intents-debate-assess').DebateExtraction;
    assessment: import('@/lib/x-intents-debate-assess').DebateAssessment;
    authors: SideAuthors;
    outcome: OutcomeSupport;
  }>;
  sourceCheck: ShadowStep<import('@/lib/x-intents-source-terms').SourceCheck>;
  /** The reviewer's decision; a suggested rewrite is recorded and never applied to the stored draft. */
  review: ShadowStep<{
    final: ReviewDecision | 'INCOMPLETE';
    reasons: string[];
    suggestedRewrite: { question: string; rule: string } | null;
    /** Why the code refused the suggested rewrite (changed numbers, direction, outcome type, failed checks); null if none. */
    rewriteRefused: string[] | null;
  }>;
  /** Sampled from the times of cited posts: an estimate, kept apart from the model's post counts. */
  momentum: {
    source: 'scan citations' | 'scan citations and the 7-day baseline';
    baseline: ShadowStep<{ posts: number }>;
    value: import('@/lib/x-intents-windows').Momentum;
  };
  /** The quality score with the enrichment in (evidence.quality stays the discovery-only score). */
  quality: QualityResult;
  cost: ResearchCost;
};

export type ShortlistEntry = {
  topic: string; question: string; heat: number;
  lower: number | null; upper: number | null; decision: string | null; review: ReviewDecision | 'INCOMPLETE' | null;
};
