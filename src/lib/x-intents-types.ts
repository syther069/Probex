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
  /** Share (0..1) of sampled posts from the 10 most active authors. */
  top10AuthorShare: number;
  /** Share (0..1) of sampled posts from accounts younger than 30 days. */
  newAccountShare: number;
  /** true when the volume is spread over the 48 h window, false for a single spike. */
  sustained: boolean;
};

export type HeatFlag = 'coordinated' | 'new_accounts' | 'spike';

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
  rule: string;
  ifUnclear: string;
  sourceName: string;
  sourceUrl: string;
  /** Share (0..1) of relevant posts expecting YES. */
  xLean: number;
  heatInputs: HeatInputs;
  /** Price intents only: asset symbol and USD threshold (at or above). */
  symbol?: string | null;
  threshold?: number | null;
  /** Word Watch only: the exact word or phrase. */
  watchWord?: string | null;
  citations: IntentCitation[];
};

export type ValidationResult = { ok: true } | { ok: false; reasons: string[] };

/** Idea 5: a similar market on a venue, display only. */
export type VenueMatch = { venue: 'kalshi' | 'polymarket'; url: string; title: string; yesPrice: number | null };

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
  xLean: number;
  approxPosts: number;
  venue: VenueMatch | null;
  counterCase: string | null;
  citations: IntentCitation[];
  model: string;
  createdAt: string;
  decidedAt: string | null;
  publishedMarketId: string | null;
  error: string | null;
};

/** Fields the job writes when it stores a new draft (store assigns id, status 'draft', timestamps). */
export type NewIntentDraft = Omit<XIntent, 'id' | 'status' | 'createdAt' | 'decidedAt' | 'publishedMarketId' | 'error' | 'peakHeat'>;
