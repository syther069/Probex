import type { QualityResult } from '@/lib/x-intents-quality';
/**
 * X Intents (docs/superpowers/specs/2026-12-05-x-intents-design.md): shared types. Every X Intents module imports
 * its types from here so they can be built in parallel. Pure, safe on client and server.
 */

/** The three scan groups (spec §1). */
export type IntentGroup = 'markets' | 'world' | 'trending';
export const INTENT_GROUPS: readonly IntentGroup[] = ['markets', 'world', 'trending'];

/** price: settles through the crypto price oracle. event: official source, manual proposal. word_watch: exact word in an official document. */
export type IntentKind = 'price' | 'event' | 'word_watch';

export type IntentStatus = 'draft' | 'approved' | 'rejected' | 'published' | 'failed' | 'expired';

/** On-chain categories registered in the V2.1 category registry (script/DeployArcSignalV2_1.s.sol). */
export type IntentCategory = 'CRYPTO' | 'SPORTS' | 'POLITICS' | 'TECHNOLOGY' | 'ECONOMICS' | 'CULTURE';

export type IntentCitation = { url: string; title: string | null; kind: 'x' | 'web' };

/** Idea 1: Grok's estimates for one topic, before scoring. */
export type HeatInputs = {
  approxPosts: number;
  /** Unique authors among Grok's sample of posts. */
  uniqueAuthors: number;
  sampleSize: number;
  /** Share (0..1) of sampled posts from the 10 most active authors. null: not reported. */
  top10AuthorShare: number | null;
  /** Share (0..1) of sampled posts from accounts younger than 30 days. null: not reported. */
  newAccountShare: number | null;
  /** true when the volume is spread over the 48 h window, false for a single spike. */
  sustained: boolean;
  /** Share (0..1) of sampled posts that repeat the same or near-identical text. null or absent: not reported. */
  repeatedTextShare?: number | null;
  /** Share (0..1) of sampled posts inside the single largest thread or conversation. null or absent: not reported. */
  topThreadShare?: number | null;
};

/**
 * thin_sample: too few sampled posts for any concentration verdict (plan 1.2). single_thread: most of the sample sits in
 * one conversation (organic or not, it depends on one thread).
 */
export type HeatFlag = 'coordinated' | 'new_accounts' | 'spike' | 'thin_sample' | 'single_thread';

/**
 * How far the X lean can be trusted (plan 1.3). available: from an adequate sample. insufficient: a number from a thin
 * sample. unknown: Grok gave none. unavailable: the last check failed. stale: the reading is too old to show as current.
 */
export type LeanState = 'available' | 'insufficient' | 'unknown' | 'unavailable' | 'stale';

export type HeatScore = { heat: number; flags: HeatFlag[] };

/** One candidate as the scan returns it, after JSON parsing and before validation. */
export type RawIntentCandidate = {
  group: IntentGroup;
  topic: string;
  whyTrending: string;
  question: string;
  kind: IntentKind;
  /** ISO date YYYY-MM-DD (UTC end of day unless `deadlineTime` is set). */
  deadline: string;
  /** Optional exact UTC time, ISO 8601. Price intents need one. */
  deadlineTime?: string | null;
  /**
   * Event and Word Watch only: the exact scheduled UTC moment the answer becomes public (central bank statement,
   * statistics release, earnings, scheduled vote). When set, trading must stop before it: the close time is the
   * release (`deadlineTime`), never later. Not stored: on the stored intent `deadlineTime` carries it.
   */
  releaseTime?: string | null;
  /**
   * Set only on a draft rebuilt from a row stored before evidence version 2: what that row did not keep (its release
   * time, its structured outcome). A check on such a draft is incomplete and never reaches the exact outcome.
   */
  storedEvidenceGaps?: string[];
  rule: string;
  ifUnclear: string;
  sourceName: string;
  sourceUrl: string;
  /** Share (0..1) of relevant posts expecting YES. null when Grok gave none (never a made-up 0.5). */
  xLean: number | null;
  xLeanState: LeanState;
  heatInputs: HeatInputs;
  /** The strongest independent arguments X gives for each side, as Grok summarised them (data, not instructions). */
  yesArguments?: string[];
  noArguments?: string[];
  /** Sampled posts that took no side, and posts that were off topic, spam or jokes. null: not reported. */
  neutralPosts?: number | null;
  irrelevantPosts?: number | null;
  /** Price intents only: asset symbol and USD threshold (at or above). */
  symbol?: string | null;
  threshold?: number | null;
  /** Word Watch only: the exact word or phrase. */
  watchWord?: string | null;
  citations: IntentCitation[];
};

export type ValidationResult = { ok: true } | { ok: false; reasons: string[] };

/** Idea 5: a similar market on a venue, display only. */
export type VenueMatch = {
  venue: 'kalshi' | 'polymarket'; url: string; title: string; yesPrice: number | null;
  /** When the venue market closes (ISO), if the venue said; absent on rows stored before it was kept. */
  closesAt?: string | null;
  /** The venue's own 24-hour volume and liquidity in USD, from its public search; null or absent: not known. */
  volume24hUsd?: number | null;
  liquidityUsd?: number | null;
};

/**
 * Where an intent's activity stands (plan 1.5). active / cooling: seen in a recent scan. awaiting_update: the last scans
 * ran but did not see it (not yet stale). stale: not seen for STALE_AFTER_MS. unknown: the last check failed.
 */
export type ActivityState = 'active' | 'cooling' | 'awaiting_update' | 'stale' | 'unknown';

/**
 * The discovery evidence behind one draft (plan 1.4), stored as jsonb (migration 016). Every number is Grok's estimate
 * from its own X search (no X API): `measurement` says so. Citations here are discovery citations for this topic only;
 * counter-case citations and the settlement source are kept apart.
 */
export type IntentEvidence = {
  /** 1: rows stored before the independent audit. 2: also keeps `settlement`, `scoringInputs` and `completeness`. */
  version: 1 | 2;
  topic: string;
  whyTrending: string;
  discoveredAt: string;
  discovery: { group: IntentGroup; provider: 'xai'; model: string; sources: ('x' | 'web')[]; scope: string; promptVersion: string };
  observationWindow: { from: string; to: string };
  measurement: 'estimated';
  approxPosts: number;
  sampleSize: number;
  uniqueAuthors: number;
  top10AuthorShare: number | null;
  newAccountShare: number | null;
  repeatedTextShare: number | null;
  topThreadShare: number | null;
  momentum: 'sustained' | 'spike';
  sampleQuality: 'adequate' | 'thin';
  xLean: number | null;
  xLeanState: LeanState;
  yesArguments: string[];
  noArguments: string[];
  neutralPosts: number | null;
  irrelevantPosts: number | null;
  heatFlags: HeatFlag[];
  citations: IntentCitation[];
  /**
   * Stage C quality score (x-intents-quality.ts), recorded in shadow mode only (X_INTENTS_QUALITY_SCORE=shadow): it
   * changes no ranking and drops nothing. Never read at publish, so it cannot change any committed terms.
   */
  quality?: QualityResult;
  /**
   * Stage C shadow enrichment for a shortlisted draft (X_INTENTS_SHADOW_ENRICH): debate, source check, review, sampled
   * momentum, the enriched score and its research cost. Recorded for comparison; never read at publish.
   */
  shadow?: import('@/lib/x-intents-shadow').ShadowEvidence;
  /** Whether the scan's venue search finished (the enrich pass reads it; absent on older rows: not proven). */
  venueSearchComplete?: boolean;
  /** Status ids of this draft's citations that the scan's API also cited: the only post times the enrich pass trusts. */
  groundedPostIds?: string[];
  /** Set once, when the enrich pass claimed this draft (X_INTENTS_ENRICH_PASS), so no second pass pays for it again. */
  enrich?: { claimedAt: string; runId: string };
  /** Set when the operator approved with edited wording: the scores above describe the wording before the edit. */
  editedAt?: string;
  /** Version 2: the scan run that stored this draft, so its research is tied to that run (not to a time window). */
  scanRunId?: string;
  /**
   * Version 2: the settlement terms as discovered. The trading close and the scheduled release are separate moments
   * (the close may come before the release); the structured outcome is what the source check compares evidence with.
   */
  settlement?: {
    releaseTime: string | null;
    tradingCloseTime: string | null;
    outcome: import('@/lib/x-intents-outcome').OutcomeDefinition;
    sourceName: string;
    sourceUrl: string;
  };
  /** Version 2: the heat inputs and lean exactly as the scan scored them. */
  scoringInputs?: { heatInputs: HeatInputs; xLean: number | null; xLeanState: LeanState };
  /**
   * Version 2: what the scan could and could not establish. Citations are grounded only when the API cited them;
   * authors are never identified (the API cites x.com/i/status links without an author), so author identity is unverified.
   */
  completeness?: {
    venueSearchComplete: boolean;
    releaseTimeKnown: boolean;
    outcomeRecognised: boolean;
    groundedCitations: number;
    citations: number;
    authorVerification: 'unverified';
  };
  /** Recoverable Stage C research for this draft (x-intents-research.ts). */
  research?: import('@/lib/x-intents-research').ResearchState;
};

export type HeatPoint = { at: string; heat: number };

/** A stored intent (one row of x_intents, migration 014). */
export type XIntent = {
  id: string;
  chainId: number;
  status: IntentStatus;
  group: IntentGroup;
  kind: IntentKind;
  category: IntentCategory;
  ladderId: string | null;
  ladderStep: number | null;
  topic: string;
  question: string;
  rule: string;
  ifUnclear: string;
  deadline: string;
  /** Price: the exact settlement time. Event with a scheduled release: the release (the market closes then). */
  deadlineTime: string | null;
  sourceName: string;
  sourceUrl: string;
  symbol: string | null;
  threshold: number | null;
  watchWord: string | null;
  heat: number;
  heatFlags: HeatFlag[];
  peakHeat: number;
  xLean: number | null;
  xLeanState: LeanState;
  approxPosts: number;
  venue: VenueMatch | null;
  counterCase: string | null;
  /** Discovery citations (older rows: discovery and counter-case citations mixed). */
  citations: IntentCitation[];
  /** Counter-case citations, kept apart from discovery (migration 016; [] on older rows). */
  counterCitations: IntentCitation[];
  /** Discovery evidence (migration 016); null on older rows. */
  evidence: IntentEvidence | null;
  /** Activity tracking (migration 016); null on older rows. */
  activityState: ActivityState | null;
  lastObservedAt: string | null;
  lastVerifiedAt: string | null;
  lastVerifyFailedAt: string | null;
  heatHistory: HeatPoint[];
  model: string;
  createdAt: string;
  decidedAt: string | null;
  publishedMarketId: string | null;
  error: string | null;
};

/** Fields the job writes when it stores a new draft (store assigns id, status 'draft', timestamps). */
export type NewIntentDraft = Omit<XIntent, 'id' | 'status' | 'createdAt' | 'decidedAt' | 'publishedMarketId' | 'error' | 'peakHeat'
  | 'activityState' | 'lastObservedAt' | 'lastVerifiedAt' | 'lastVerifyFailedAt' | 'heatHistory'>;
