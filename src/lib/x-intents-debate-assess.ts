/**
 * The pure half of X Intents debate extraction: the shapes Grok's reply is parsed into, and the fixed rules (spec 4.2,
 * 4.3) that turn it into a verdict. No network code, so the quality score and client views can use it.
 */
import { MIN_CONCENTRATION_SAMPLE } from '@/lib/x-intents-rules';
import type { LeanState } from '@/lib/x-intents-types';

/** Spec 3: the supported debate structures. */
export const DEBATE_STRUCTURES = ['by_date', 'threshold', 'scheduled_decision', 'competition', 'milestone', 'price_at_time'] as const;
/** Spec 3: topics that are rejected or watchlisted. */
export const DEBATE_REJECT_REASONS = [
  'completed_event', 'celebrity_drama', 'meme', 'promotion', 'one_sided_announcement', 'generic_excitement',
  'unverified_speculation', 'coordinated', 'no_settlement_source',
] as const;
export type DebateStructure = (typeof DEBATE_STRUCTURES)[number];
export type DebateRejectReason = (typeof DEBATE_REJECT_REASONS)[number];

/** Spec 4.2 pilot settings. */
export const MIN_ARGUMENTS_PER_SIDE = 2;
export const MIN_DISTINCT_AUTHORS = 30;
export const MIN_CONVERSATIONS = 2;

/**
 * `author`: the X handle (lower case) the API's own citation gives for a grounded post, never the URL the model wrote (it
 * could name anyone); null when the citation names none (x.com/i/status, the API's usual form): unknown. Absent on
 * extractions stored before the author was recorded: unknown too.
 */
export type DebateArgument = { text: string; postUrl: string | null; grounded: boolean; author?: string | null };
export type DebateCounts = {
  postsRead: number | null; relevant: number | null;
  yes: number | null; no: number | null; neutral: number | null; uncertain: number | null; irrelevant: number | null;
  yesAuthors: number | null; noAuthors: number | null; uniqueAuthors: number | null; conversations: number | null;
};
export type DebateExtraction = {
  version: string;
  measurement: 'estimated';
  /** null: not reported. 'unknown': a value outside the list. */
  structure: DebateStructure | 'unknown' | null;
  rejectReason: DebateRejectReason | 'unknown' | null;
  matchesQuestion: boolean | null;
  recent: string | null; whyGrowing: string | null; uncertainEvent: string | null; disputedOutcome: string | null; whyTradersCare: string | null;
  yesArguments: DebateArgument[] | null;
  noArguments: DebateArgument[] | null;
  upcoming: { what: string; date: string | null }[] | null;
  /** Grok's suggestion, kept for comparison with the draft's source; never replaces it. */
  settlementSource: { name: string | null; url: string | null; allowed: boolean } | null;
  counts: DebateCounts;
  /** false: the counts did not add up, so the class counts were dropped to unknown. */
  countsConsistent: boolean;
};

/** The numeric id of an X post URL (x.com or twitter.com), or null. */
export const postId = (url: string | null | undefined): string | null => url?.match(/\/status(?:es)?\/(\d+)/)?.[1] ?? null;

const NOT_A_HANDLE = new Set(['i', 'intent', 'home', 'search', 'hashtag', 'share', 'web']);

/** The author handle in an X post URL (lower case), or null when the URL does not name one (e.g. x.com/i/status/1). */
export function authorOf(url: string | null | undefined): string | null {
  const handle = url?.match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/\d+/i)?.[1];
  if (!handle) return null;
  const lower = handle.toLowerCase();
  return NOT_A_HANDLE.has(lower) ? null : lower;
}

export type DebateVerdict = 'supported' | 'watchlist' | 'reject' | 'incomplete';
export type DebateAssessment = {
  verdict: DebateVerdict; reasons: string[];
  /** Share of YES among authors who took a side; null when not counted. Independent of the scan's lean. */
  lean: number | null; leanState: LeanState;
  groundedYes: number | null; groundedNo: number | null;
  /**
   * Pre-live audit 1.4: distinct known authors per side among the supported posts, without authors who argued both sides.
   * Posts are never speakers by themselves; a post with no known author is counted apart as unknown. Null: not reported.
   */
  independentYes: number | null; independentNo: number | null;
  unknownAuthorYes: number | null; unknownAuthorNo: number | null;
  authorOverlap: string[];
};

/** The fixed rules of spec 4.2 and 4.3. Shadow only: nothing acts on the verdict yet. */
export function assessDebate(d: DebateExtraction): DebateAssessment {
  const reasons: string[] = [];
  const c = d.counts;
  // One post is one piece of evidence: repeated citations count once, and a post cited for both sides counts for neither.
  const ids = (list: DebateArgument[] | null) => new Set((list ?? []).filter((a) => a.grounded).map((a) => postId(a.postUrl) as string));
  const yesIds = ids(d.yesArguments);
  const noIds = ids(d.noArguments);
  const groundedYes = d.yesArguments ? [...yesIds].filter((id) => !noIds.has(id)).length : null;
  const groundedNo = d.noArguments ? [...noIds].filter((id) => !yesIds.has(id)).length : null;
  // Speakers, not posts: one author's posts count once, an author on both sides counts for neither, unknown stays unknown.
  const side = (list: DebateArgument[] | null, own: Set<string>, other: Set<string>) => {
    const authors = new Set<string>();
    const unknownPosts = new Set<string>();
    for (const a of list ?? []) {
      const id = postId(a.postUrl);
      if (!a.grounded || id === null || !own.has(id) || other.has(id)) continue;
      if (a.author) authors.add(a.author);
      else unknownPosts.add(id);
    }
    return { authors, unknown: unknownPosts.size };
  };
  const ys = side(d.yesArguments, yesIds, noIds);
  const ns = side(d.noArguments, noIds, yesIds);
  const authorOverlap = [...ys.authors].filter((h) => ns.authors.has(h)).sort();
  const own = (set: Set<string>) => [...set].filter((h) => !authorOverlap.includes(h)).length;
  const speakers = {
    independentYes: d.yesArguments ? own(ys.authors) : null, independentNo: d.noArguments ? own(ns.authors) : null,
    unknownAuthorYes: d.yesArguments ? ys.unknown : null, unknownAuthorNo: d.noArguments ? ns.unknown : null, authorOverlap,
  };
  const { independentYes, independentNo } = speakers;
  // The lean and its trust read the same people: authors who took a side (posts when authors were not counted).
  const byAuthors = c.yesAuthors !== null && c.noAuthors !== null;
  const yes = byAuthors ? c.yesAuthors : c.yes;
  const no = byAuthors ? c.noAuthors : c.no;
  const sided = yes !== null && no !== null ? yes + no : null;
  const lean = sided ? (yes as number) / sided : null;
  const leanState: LeanState = lean === null ? 'unknown' : (sided as number) >= MIN_CONCENTRATION_SAMPLE ? 'available' : 'insufficient';
  const base = { lean, leanState, groundedYes, groundedNo, ...speakers };

  if (d.rejectReason && d.rejectReason !== 'unknown') reasons.push(d.rejectReason);
  if (d.matchesQuestion === false) reasons.push('the question does not match the conversation');
  if (reasons.length) return { verdict: 'reject', reasons, ...base };

  if (groundedYes === null || groundedNo === null) reasons.push('arguments were not reported');
  if (c.yes === null || c.no === null) reasons.push(d.countsConsistent ? 'opinion counts were not reported' : 'counts do not add up');
  if (reasons.length) return { verdict: 'incomplete', reasons, ...base };

  if (d.rejectReason === 'unknown') reasons.push('unrecognised reject reason');
  if (d.matchesQuestion === null) reasons.push('match with the conversation not reported');
  const speakerGap = (label: 'YES' | 'NO', posts: number, known: number, unknown: number) => {
    if (posts < MIN_ARGUMENTS_PER_SIDE) reasons.push(`fewer than ${MIN_ARGUMENTS_PER_SIDE} supported ${label} arguments`);
    else if (known < MIN_ARGUMENTS_PER_SIDE) {
      reasons.push(`fewer than ${MIN_ARGUMENTS_PER_SIDE} independent ${label} speakers (${posts} supported posts, ${known} known author${known === 1 ? '' : 's'}, ${unknown} unknown)`);
    }
  };
  speakerGap('YES', groundedYes as number, independentYes as number, ys.unknown);
  speakerGap('NO', groundedNo as number, independentNo as number, ns.unknown);
  if (authorOverlap.length) reasons.push(`${authorOverlap.length} author${authorOverlap.length === 1 ? '' : 's'} argued both sides; counted for neither`);
  if (c.uniqueAuthors === null || c.uniqueAuthors < MIN_DISTINCT_AUTHORS) reasons.push(`fewer than ${MIN_DISTINCT_AUTHORS} distinct authors`);
  if (c.conversations === null || c.conversations < MIN_CONVERSATIONS) reasons.push(`evidence from fewer than ${MIN_CONVERSATIONS} conversations`);
  if (leanState !== 'available') reasons.push('too few opinions to read a split');
  return { verdict: reasons.length ? 'watchlist' : 'supported', reasons, ...base };
}

