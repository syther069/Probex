/**
 * X Intents job (plan T5; spec section 4). One run per interval on the active network:
 *   guards (interval, daily Grok call cap) → expire old drafts → scan 3 groups → validate (rules) → heat, category →
 *   ladders → venue check → counter-case for the top drafts → store as drafts → re-score live intents.
 * Every dependency is injected so the whole run is testable without a database, Grok or the venues. The job only
 * drafts: it never publishes, on any network. An operator approves drafts at /ops/intents.
 */
import { DEFAULT_REJECTED_WINDOW_DAYS, findEquivalent, priceTwinKey, type ExistingIntent } from '@/lib/x-intents-equivalence';
import { momentumOf, statusIdOf, windowCounts } from '@/lib/x-intents-windows';
import { randomUUID } from 'node:crypto';
import { attemptCost, type ModePolicy, type OperatingMode } from '@/lib/ai-usage';
import { scoreQuality, type QualityBand, type QualityResult } from '@/lib/x-intents-quality';
import type { AttemptGate, XaiUsageReporter } from '@/lib/xai';
import { assessDebate, type DebateResult } from '@/lib/x-intents-debate';
import type { BaselineResult } from '@/lib/x-intents-baseline';
import { pickRechecks, recheckAction, type RecheckIntent, type RecheckOutcome } from '@/lib/x-intents-recheck';
import type { ReviewOutcome } from '@/lib/x-intents-review';
import type { ReviewContext } from '@/lib/x-intents-review-assess';
import type { SourceCheckResult } from '@/lib/x-intents-source-check';
import type { ValidateOptions } from '@/lib/x-intents-rules';
import {
  noCost, outcomeSupport, rankShadow, SHADOW_VERSION, shortlistOf, sideAuthors,
  type ResearchCost, type ShadowConfig, type ShadowEvidence, type ShadowStep, type ShortlistEntry,
} from '@/lib/x-intents-shadow';
import { categoryFor, isCooling, sampleAdequate, scoreHeat, validateCandidate } from '@/lib/x-intents-rules';
import { canonicalPriceWording } from '@/lib/x-intents-price-terms';
import { outcomeFromDraft } from '@/lib/x-intents-outcome';
import { SCAN_LOOKBACK_HOURS, SCAN_PROMPT_VERSION, type CounterCase, type ScanResult } from '@/lib/x-intents-scan';
import type { IntentRunSummary, LiveIntentHeat } from '@/lib/x-intents-store';
import { matchScore, MIN_OVERLAP } from '@/lib/x-intents-venue';
import {
  INTENT_GROUPS, type ActivityState, type HeatPoint, type IntentEvidence, type HeatScore, type IntentCitation, type IntentGroup, type NewIntentDraft, type RawIntentCandidate,
  type VenueMatch, type XIntent,
} from '@/lib/x-intents-types';

/** The 3 scans each run makes, counted against the daily cap before the run starts. */
export const SCAN_CALLS = INTENT_GROUPS.length;
export const MAX_LADDER_STEPS = 3;
const CONCURRENCY = 4;
/** Stage C shadow calls in flight at once (they share the cap and the time budget with the counter-cases). */
const SHADOW_CONCURRENCY = 2;
/** No new counter-case starts after this long into a run, so the run ends inside the route's 300 s limit. */
export const COUNTER_CASE_TIME_BUDGET_MS = 230_000;
/** Scans are aborted this long into a run (each normally takes about two minutes). */
export const SCAN_TIME_BUDGET_MS = 200_000;
/**
 * No Grok request (or retry) is still running this long into a run: the signal aborts it, so the store, the backfill
 * write-back and finishRun always happen inside the route's 300 s limit.
 */
export const GROK_DEADLINE_MS = 255_000;
/**
 * A Grok call needs about this long to finish. Live run 2026-12-14: a counter-case took 37 s, and debates and the
 * baseline were still running 45 s in when the deadline aborted them (and may still be billed).
 */
export const MIN_CALL_HEADROOM_MS = 60_000;
/** No call (counter-case or Stage C) starts later than this into a pass, so none is cut off by GROK_DEADLINE_MS. */
export const LAST_CALL_START_MS = GROK_DEADLINE_MS - MIN_CALL_HEADROOM_MS;

/**
 * Passed to every Grok call: an abort signal for the run's deadline and the budget gate, asked before every HTTP attempt
 * (retries and the backup key too). The gate takes a daily-cap slot and, when enforcing, a spending hold per attempt;
 * each attempt reports to its own permit, so its hold is reconciled with its own usage record.
 */
export type GrokCallControl = { signal?: AbortSignal; onAttempt?: () => void; onUsage?: XaiUsageReporter; beforeAttempt?: AttemptGate };

export type XIntentsFeature = 'x-intents.scan' | 'x-intents.counter-case' | 'x-intents.debate' | 'x-intents.review' | 'x-intents.source-check'
  | 'x-intents.baseline' | 'x-intents.recheck';

/** The budget for one run, read once at its start (Stage B, plan phase 15). */
export type BudgetPlan = {
  /** X_INTENTS_BUDGET_ENFORCE: holds are taken and the mode decides. Off: usage is only recorded. */
  enforce: boolean;
  mode: OperatingMode;
  /** The limit that decided the mode, or null when no limit is set. */
  limiting: string | null;
  remaining: number | null;
  /** Most this run may hold in total; null = no per-run limit. */
  allowanceUsd: number | null;
  policy: ModePolicy;
  scanEstimateUsd: number;
  counterEstimateUsd: number;
  /** Estimates for the Stage C calls (debate, source check, review, baseline, recheck); 0 when absent. */
  estimates?: Partial<Record<XIntentsFeature, number>>;
  notes: string[];
};

/** Budget hooks (src/lib/x-intents-budget.ts in production). Optional: without it nothing is recorded or held. */
export type JobBudget = {
  plan(intervalHours: number, now: Date): Promise<BudgetPlan>;
  /** Holds the estimate for one paid call: the hold's id, or null when it would pass a limit. */
  reserve(feature: XIntentsFeature, estimateUsd: number, runId: string): Promise<string | null>;
  release(holdId: string): Promise<void>;
  /** Records every HTTP attempt of one call in the usage ledger. */
  reporter(feature: XIntentsFeature, call: { runId: string; holdId: string | null; estimateUsd: number }): XaiUsageReporter;
};

export type JobConfig = {
  intervalHours: number; dailyCallCap: number; maxPerRun: number; blockedElectionCountries: string[];
  /** Drafts a run aims for. A run that stores fewer says so; it never spends extra calls to reach it. */
  targetPerRun: number;
  /** X_INTENTS_QUALITY_SCORE=shadow: record the Stage C quality score with each draft. It changes nothing else. */
  qualityShadow?: boolean;
  /** Stage C paid enrichment and the targeted recheck (x-intents-shadow.ts shadowConfig); both off when absent. */
  shadow?: ShadowConfig;
};

const positive = (value: string | undefined, fallback: number, { integer = false, max = Infinity } = {}) => {
  const n = Number(value);
  if (value === undefined || value.trim() === '' || !Number.isFinite(n) || n <= 0 || (integer && !Number.isInteger(n))) return fallback;
  return Math.min(n, max);
};

/** X_INTENTS_* settings with defaults (interval 4 h, cap 30 calls/day, 10 counter-cases and a 10-draft target per run). */
export function jobConfig(env: Record<string, string | undefined> = process.env): JobConfig {
  return {
    intervalHours: positive(env.X_INTENTS_INTERVAL_HOURS, 4, { max: 24 }),
    dailyCallCap: positive(env.X_INTENTS_DAILY_CALL_CAP, 30, { integer: true, max: 500 }),
    maxPerRun: positive(env.X_INTENTS_MAX_PER_RUN, 10, { integer: true, max: 20 }),
    targetPerRun: positive(env.X_INTENTS_TARGET_PER_RUN, 10, { integer: true, max: 40 }),
    qualityShadow: env.X_INTENTS_QUALITY_SCORE?.trim().toLowerCase() === 'shadow',
    blockedElectionCountries: (env.X_INTENTS_BLOCKED_ELECTION_COUNTRIES ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  };
}

export type XIntentsJobDeps = {
  chainId: number;
  network: 'testnet' | 'mainnet';
  now: () => Date;
  config: JobConfig;
  store: {
    lastRunStartedAt(chainId: number): Promise<string | null>;
    grokCallsToday(chainId: number): Promise<number>;
    startRun(chainId: number, minIntervalHours: number, plannedCalls: number): Promise<string | null>;
    /** Counts a granted attempt in the run row before it is sent (pre-live audit 1.7). */
    recordGrokAttempt(chainId: number, runId: string, attempt: number): Promise<boolean>;
    finishRun(chainId: number, id: string, summary: IntentRunSummary): Promise<void>;
    expireOldDrafts(chainId: number): Promise<number>;
    liveIntentQuestions(chainId: number): Promise<string[]>;
    /** Draft, approved and published price intents: a new price draft may not repeat their coin, threshold and time. */
    livePriceIntents(chainId: number): Promise<XIntent[]>;
    /** Existing intents for the equivalent-market check (shadow only); optional so a store without it compares within the run. */
    intentsForEquivalence?(chainId: number, sinceDays: number): Promise<XIntent[]>;
    insertIntentDrafts(chainId: number, drafts: NewIntentDraft[], now?: Date): Promise<XIntent[]>;
    liveIntentsForRescore(chainId: number): Promise<LiveIntentHeat[]>;
    recordObservation(chainId: number, id: string, o: { heat: number; flags: HeatScore['flags']; state: ActivityState; at: string; history: HeatPoint[] }): Promise<boolean>;
    recordActivityState(chainId: number, id: string, state: ActivityState, failedAt: string | null, verifiedAt?: string | null): Promise<boolean>;
    /** Migration 016 is applied (Stage A columns exist). */
    xIntentsSchemaReady(): Promise<boolean>;
    draftsMissingCounterCase(chainId: number, limit: number): Promise<XIntent[]>;
    setCounterCase(chainId: number, id: string, text: string, citations: IntentCitation[]): Promise<boolean>;
    /** Enrich pass: the newest run row on this chain (finishedAt null while it runs). */
    latestRun?(chainId: number): Promise<{ id: string; startedAt: string; finishedAt: string | null } | null>;
    /** Enrich pass: marks that run's drafts claimed (evidence.enrich) and returns them, once: a second call gets none. */
    claimDraftsForEnrich?(chainId: number, run: { id: string; startedAt: string; finishedAt: string }, at: string): Promise<XIntent[]>;
    /** Enrich pass: counts one more attempt on the scan's run row (grok_calls + 1) before it is sent. */
    addGrokAttempt?(chainId: number, runId: string): Promise<boolean>;
    /** Enrich pass: stores a draft's Stage C evidence, while it is still a draft. */
    setShadowEvidence?(chainId: number, id: string, shadow: ShadowEvidence): Promise<boolean>;
  };
  /**
   * 'scan' (default): discover and store drafts. 'enrich': no scan and no new run row; the counter-cases and Stage C work
   * for the last scan's drafts, with a time budget of its own (X_INTENTS_ENRICH_PASS).
   */
  pass?: 'scan' | 'enrich';
  scanGroup(group: IntentGroup, control?: GrokCallControl): Promise<ScanResult>;
  checkVenues(candidate: RawIntentCandidate): Promise<{ match: VenueMatch | null; complete: boolean }>;
  writeCounterCase(candidate: RawIntentCandidate, control?: GrokCallControl): Promise<CounterCase | null>;
  /** Stage C calls (x-intents-debate, -source-check, -review, -baseline, -recheck). Used only when config.shadow enables them. */
  shadow?: ShadowDeps;
  newId?: () => string;
  /** Override of COUNTER_CASE_TIME_BUDGET_MS (tests). */
  timeBudgetMs?: number;
  budget?: JobBudget;
};

export type ShadowDeps = {
  extractDebate(candidate: RawIntentCandidate, control: GrokCallControl): Promise<DebateResult>;
  checkSource(candidate: RawIntentCandidate, control: GrokCallControl): Promise<SourceCheckResult>;
  reviewDraft(candidate: RawIntentCandidate, ctx: ReviewContext, control: GrokCallControl, validate: ValidateOptions): Promise<ReviewOutcome>;
  sampleBaseline(topics: { topic: string; question: string }[], control: GrokCallControl): Promise<BaselineResult>;
  recheckIntent(intent: RecheckIntent, control: GrokCallControl): Promise<RecheckOutcome>;
};

export type Rejection = { group: IntentGroup; question: string; reasons: string[] };
type GroupCounts = { scanned: number; valid: number; stored: number };

export type XIntentsRunResult = {
  chainId: number;
  network: 'testnet' | 'mainnet';
  skipped?: string;
  runId: string | null;
  groups: Record<IntentGroup, GroupCounts>;
  /** Drafts prepared for the store; `stored` is how many it kept (a live duplicate question is skipped there too). */
  drafted: number;
  stored: number;
  rejected: Rejection[];
  errors: string[];
  /** Grok calls this run made (scans plus counter-cases). */
  grokCalls: number;
  /** Counter-cases written for this run's drafts, and for earlier drafts that had none (backfill). */
  counterCases: number;
  backfilled: number;
  /** Scan pass with X_INTENTS_ENRICH_PASS: Stage C work was left to the enrich pass. */
  shadowDeferred?: boolean;
  /** Counter-cases not started because the run's time budget ran out. */
  skippedForTime: number;
  /** Grok calls on this chain today (UTC), including this run's own once it has finished. */
  callsToday: number;
  expired: number;
  rescored: number;
  /** Live intents no scan saw this run: their heat is kept as it was (not re-seen is not the same as cooling). */
  unseen: number;
  /** Live intents whose group's scan failed this run: activity unknown, not inactive. */
  verifyFailed: number;
  /** Set when the run stored fewer drafts than config.targetPerRun (no extra calls are made to reach it). */
  belowTarget?: string;
  /** Shadow quality decisions for this run's drafts (X_INTENTS_QUALITY_SCORE=shadow only). */
  quality?: Partial<Record<QualityBand | 'incomplete', number>>;
  /** What the budget allowed this run (absent without budget hooks). Held amounts are estimates, not bills. */
  budget?: {
    enforce: boolean; mode: OperatingMode; limiting: string | null; allowanceUsd: number | null; heldUsd: number;
    /** Groups not scanned for budget: their live intents count as not seen, never as failed. */
    skippedGroups: IntentGroup[];
    /** Paid calls not made because a hold was refused. */
    refused: number;
    notes: string[];
  };
  /**
   * Stage C shadow enrichment (X_INTENTS_SHADOW_ENRICH): the current shortlist (top of the stored order) beside the
   * shadow one (the same drafts ranked by the enriched score). For comparison only: nothing is dropped or reordered.
   */
  shadow?: {
    shortlistSize: number; current: ShortlistEntry[]; shadow: ShortlistEntry[];
    /** Steps by outcome; `calls` are granted HTTP attempts, also counted in grokCalls. */
    calls: number; done: number; failed: number; refused: number; skippedForTime: number; cost: ResearchCost;
  };
  /** Targeted rechecks (X_INTENTS_RECHECK) of live intents no scan saw. */
  recheck?: { picked: number; observed: number; noEvidence: number; failed: number; refused: number; skippedForTime: number };
};

/** A live intent not seen by any scan for this long is stale (its last heat is no longer current). */
export const STALE_AFTER_MS = 24 * 3_600_000;

// ---------------------------------------------------------------------------------------------------------------
// Ladders (spec idea 4)

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

/** The question with its dates removed, for spotting the same question asked for several deadlines. */
export function questionStem(question: string): string {
  return question.toLowerCase()
    .replace(/\b\d{4}-\d{2}-\d{2}(t[\d:.]+z?)?\b/g, ' ')
    .replace(new RegExp(`\\b${MONTH}\\.?\\s*\\d{0,2}(st|nd|rd|th)?,?\\s*(\\d{4})?\\b`, 'g'), ' ')
    .replace(/\b(19|20)\d{2}\b/g, ' ')
    .replace(/[^a-z0-9$%.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export type LadderItem = { candidate: RawIntentCandidate; ladderId: string | null; ladderStep: number | null };

/**
 * Price levels on one topic (kind 'price', same symbol, different thresholds) or one question stem with different
 * deadlines become one ladder of at most 3 steps, ordered by level or date. Steps past the third are returned as
 * overflow. Order of `items` follows the input, except that ladder steps sit together in step order.
 */
export function assignLadders(candidates: RawIntentCandidate[], newId: () => string = randomUUID): { items: LadderItem[]; overflow: RawIntentCandidate[] } {
  const groups = new Map<string, RawIntentCandidate[]>();
  const keyOf = (c: RawIntentCandidate) => (c.kind === 'price' && c.symbol && typeof c.threshold === 'number'
    // Steps of a price ladder share one settlement time; normalised so '...00Z' and '...00.000Z' match.
    ? `price|${c.topic.trim().toLowerCase()}|${c.symbol.toUpperCase()}|${Date.parse(c.deadlineTime || `${c.deadline}T23:59:59Z`)}`
    : `date|${c.kind}|${questionStem(c.question)}`);
  for (const c of candidates) groups.set(keyOf(c), [...(groups.get(keyOf(c)) ?? []), c]);

  const items: LadderItem[] = [];
  const overflow: RawIntentCandidate[] = [];
  const done = new Set<string>();
  for (const c of candidates) {
    const key = keyOf(c);
    if (done.has(key)) continue;
    done.add(key);
    const members = groups.get(key)!;
    const order = key.startsWith('price|')
      ? (x: RawIntentCandidate) => x.threshold as number
      : (x: RawIntentCandidate) => Date.parse(x.deadlineTime || `${x.deadline}T23:59:59Z`);
    const distinct = new Set(members.map(order));
    if (members.length < 2 || distinct.size !== members.length) {
      for (const m of members) items.push({ candidate: m, ladderId: null, ladderStep: null });
      continue;
    }
    const sorted = [...members].sort((a, b) => order(a) - order(b));
    const id = newId();
    sorted.slice(0, MAX_LADDER_STEPS).forEach((m, i) => items.push({ candidate: m, ladderId: id, ladderStep: i + 1 }));
    overflow.push(...sorted.slice(MAX_LADDER_STEPS));
  }
  return { items, overflow };
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers

async function mapLimit<T, R>(list: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const short = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}...` : text);

/** What a row stored before evidence version 2 did not keep: its checks are incomplete, never upgraded. */
export const LEGACY_EVIDENCE_GAP = 'stored before evidence version 2: the scheduled release time and the structured outcome were not kept';

/**
 * A stored draft as a candidate. The scheduled release comes from the stored evidence (version 2); the close
 * (`deadlineTime`) is never taken for it, since trading may stop before the release. An older row, or one whose
 * evidence was lost, says so in `storedEvidenceGaps`, and its source check cannot reach the exact outcome.
 */
export function intentAsCandidate(x: XIntent): RawIntentCandidate {
  const e = x.evidence;
  const v2 = e?.version === 2 && e.settlement ? e.settlement : null;
  return {
    group: x.group, topic: x.topic, whyTrending: e?.whyTrending ?? '', question: x.question, kind: x.kind, deadline: x.deadline,
    deadlineTime: x.deadlineTime, releaseTime: v2 ? v2.releaseTime : null, rule: x.rule, ifUnclear: x.ifUnclear, sourceName: x.sourceName,
    sourceUrl: x.sourceUrl, xLean: x.xLean, xLeanState: x.xLeanState,
    heatInputs: { approxPosts: x.approxPosts, uniqueAuthors: 0, sampleSize: 0, top10AuthorShare: null, newAccountShare: null, sustained: false },
    symbol: x.symbol, threshold: x.threshold, watchWord: x.watchWord, citations: x.citations,
    ...(x.kind !== 'price' && !v2 ? { storedEvidenceGaps: [LEGACY_EVIDENCE_GAP] } : {}),
  };
}

/** The discovery evidence stored with a draft (plan 1.4). Every number is Grok's estimate (no X API). */
export function buildEvidence(
  c: RawIntentCandidate, heat: HeatScore, model: string, now: Date, quality?: QualityResult, shadow?: ShadowEvidence,
  /** What the enrich pass needs to score the draft later as the scan would have. */
  forEnrich?: { venueSearchComplete: boolean; groundedPostIds: string[]; scanRunId?: string },
): IntentEvidence {
  const h = c.heatInputs;
  const release = c.kind !== 'price' && c.releaseTime ? c.releaseTime : null;
  return {
    version: 2, topic: c.topic, whyTrending: c.whyTrending, discoveredAt: now.toISOString(),
    discovery: { group: c.group, provider: 'xai', model, sources: ['x', 'web'], scope: 'worldwide, any language', promptVersion: SCAN_PROMPT_VERSION },
    observationWindow: { from: new Date(now.getTime() - SCAN_LOOKBACK_HOURS * 3_600_000).toISOString(), to: now.toISOString() },
    measurement: 'estimated', approxPosts: h.approxPosts, sampleSize: h.sampleSize, uniqueAuthors: h.uniqueAuthors,
    top10AuthorShare: h.top10AuthorShare, newAccountShare: h.newAccountShare, repeatedTextShare: h.repeatedTextShare ?? null,
    topThreadShare: h.topThreadShare ?? null, momentum: h.sustained ? 'sustained' : 'spike',
    sampleQuality: sampleAdequate(h) ? 'adequate' : 'thin', xLean: c.xLean, xLeanState: c.xLeanState,
    yesArguments: c.yesArguments ?? [], noArguments: c.noArguments ?? [], neutralPosts: c.neutralPosts ?? null,
    irrelevantPosts: c.irrelevantPosts ?? null, heatFlags: heat.flags, citations: c.citations,
    ...(quality ? { quality } : {}),
    ...(shadow ? { shadow } : {}),
    ...(forEnrich ? { venueSearchComplete: forEnrich.venueSearchComplete, groundedPostIds: forEnrich.groundedPostIds } : {}),
    ...(forEnrich?.scanRunId ? { scanRunId: forEnrich.scanRunId } : {}),
    settlement: {
      releaseTime: release, tradingCloseTime: c.deadlineTime ?? null, outcome: outcomeFromDraft(c), sourceName: c.sourceName, sourceUrl: c.sourceUrl,
    },
    scoringInputs: { heatInputs: { ...h }, xLean: c.xLean, xLeanState: c.xLeanState },
    completeness: {
      venueSearchComplete: forEnrich?.venueSearchComplete ?? false, releaseTimeKnown: release !== null,
      outcomeRecognised: outcomeFromDraft(c).indicator !== null, groundedCitations: forEnrich?.groundedPostIds.length ?? 0,
      citations: c.citations.length, authorVerification: 'unverified',
    },
  };
}

const emptyGroups = (): Record<IntentGroup, GroupCounts> =>
  Object.fromEntries(INTENT_GROUPS.map((g) => [g, { scanned: 0, valid: 0, stored: 0 }])) as Record<IntentGroup, GroupCounts>;

// ---------------------------------------------------------------------------------------------------------------
// The run

export type Draft = LadderItem & { heat: HeatScore; model: string; venue: VenueMatch | null; venueComplete: boolean; counter: CounterCase | null };

/** Coordinated last, then heat; a ladder ranks by its hottest step and its steps stay together, in step order. */
function rankDrafts(drafts: Draft[]): Draft[] {
  const units = new Map<string, Draft[]>();
  drafts.forEach((d, i) => {
    const key = d.ladderId ?? `single:${i}`;
    units.set(key, [...(units.get(key) ?? []), d]);
  });
  return [...units.values()]
    .map((steps) => ({
      steps: [...steps].sort((a, b) => (a.ladderStep ?? 0) - (b.ladderStep ?? 0)),
      heat: Math.max(...steps.map((s) => s.heat.heat)),
      coordinated: steps.some((s) => s.heat.flags.includes('coordinated')),
    }))
    .sort((a, b) => Number(a.coordinated) - Number(b.coordinated) || b.heat - a.heat)
    .flatMap((u) => u.steps);
}

/**
 * Enrich pass: a stored draft rebuilt as the scan made it. The heat inputs, arguments and venue-search result come from
 * its evidence (never the zeroed inputs of intentAsCandidate); null when the row has no evidence.
 */
export function draftFromStored(x: XIntent): Draft | null {
  const e = x.evidence;
  if (!e) return null;
  const candidate: RawIntentCandidate = {
    ...intentAsCandidate(x), whyTrending: e.whyTrending,
    // Version 2 keeps the heat inputs as scored; an older row is rebuilt from its summary fields.
    heatInputs: e.scoringInputs ? { ...e.scoringInputs.heatInputs } : {
      approxPosts: e.approxPosts, uniqueAuthors: e.uniqueAuthors, sampleSize: e.sampleSize, top10AuthorShare: e.top10AuthorShare,
      newAccountShare: e.newAccountShare, repeatedTextShare: e.repeatedTextShare, topThreadShare: e.topThreadShare, sustained: e.momentum === 'sustained',
    },
    yesArguments: e.yesArguments, noArguments: e.noArguments, neutralPosts: e.neutralPosts, irrelevantPosts: e.irrelevantPosts,
  };
  return {
    candidate, ladderId: x.ladderId, ladderStep: x.ladderStep, heat: { heat: x.heat, flags: x.heatFlags }, model: x.model,
    venue: x.venue, venueComplete: e.venueSearchComplete ?? false,
    counter: x.counterCase ? { text: x.counterCase, citations: x.counterCitations } : null,
  };
}

export async function runXIntents(deps: XIntentsJobDeps): Promise<XIntentsRunResult> {
  const { chainId, network, config, store } = deps;
  const now = deps.now();
  const result: XIntentsRunResult = {
    chainId, network, runId: null, groups: emptyGroups(), drafted: 0, stored: 0, rejected: [], errors: [],
    grokCalls: 0, counterCases: 0, backfilled: 0, skippedForTime: 0, callsToday: 0, expired: 0, rescored: 0, unseen: 0, verifyFailed: 0,
  };
  const started = now.getTime();
  const timeBudget = deps.timeBudgetMs ?? COUNTER_CASE_TIME_BUDGET_MS;

  // Stage A writes the columns of migration 016: without them the run would fail at the insert, so it does not start.
  if (!(await store.xIntentsSchemaReady())) {
    return { ...result, skipped: 'Database migration 016 (x_intents evidence) is not applied yet' };
  }
  const enrichPass = deps.pass === 'enrich';
  type EnrichStore = Required<Pick<XIntentsJobDeps['store'], 'latestRun' | 'claimDraftsForEnrich' | 'addGrokAttempt' | 'setShadowEvidence'>>;
  let enrichStore: EnrichStore | null = null;
  let target: { id: string; startedAt: string; finishedAt: string } | null = null;
  if (enrichPass) {
    // The enrich pass opens no run row (the interval guard would refuse it, or push back the next scan): it works on
    // the last scan's drafts and counts its attempts on that scan's row.
    const skip = (reason: string) => ({ ...result, skipped: reason });
    if (!config.shadow?.enrichPass) return skip('X_INTENTS_ENRICH_PASS is not true');
    if (!store.latestRun || !store.claimDraftsForEnrich || !store.addGrokAttempt || !store.setShadowEvidence) return skip('this store has no enrich pass');
    enrichStore = store as EnrichStore;
    const run = await enrichStore.latestRun(chainId);
    if (!run) return skip('no scan run to enrich');
    if (!run.finishedAt) return skip(`the last scan run (${run.id}) has not finished`);
    if (now.getTime() - Date.parse(run.startedAt) > config.intervalHours * 3_600_000) {
      return skip(`the last scan run started more than ${config.intervalHours} hours ago`);
    }
    // The daily call cap counts a run's attempts on the UTC day the run started: a pass on a later day would hide its calls.
    if (run.startedAt.slice(0, 10) !== now.toISOString().slice(0, 10)) return skip('the last scan run started on an earlier UTC day');
    target = { id: run.id, startedAt: run.startedAt, finishedAt: run.finishedAt };
  } else {
    const last = await store.lastRunStartedAt(chainId);
    if (last && now.getTime() - Date.parse(last) < config.intervalHours * 3_600_000) {
      return { ...result, skipped: `A run started within the last ${config.intervalHours} hours (${last})` };
    }
  }
  // Budget: which groups this run may scan, and how much it may hold. Without enforcement every group is scanned.
  let plan: BudgetPlan | null = null;
  if (deps.budget) {
    try {
      plan = await deps.budget.plan(config.intervalHours, now);
    } catch (error) {
      // The production plan() falls back on its own; anything thrown here is unexpected, so no paid call is made.
      return { ...result, skipped: `The budget could not be read: ${message(error)}` };
    }
  }
  const enforce = Boolean(plan?.enforce);
  // The enrich pass scans nothing. Its allowance is a fresh plan, so the daily and monthly budgets bound scan and enrich
  // together; the per-run cap applies to each pass on its own.
  let groups: IntentGroup[] = enrichPass ? [] : [...INTENT_GROUPS];
  if (plan && enforce) {
    result.budget = {
      enforce, mode: plan.mode, limiting: plan.limiting, allowanceUsd: plan.allowanceUsd, heldUsd: 0, skippedGroups: [], refused: 0, notes: [...plan.notes],
    };
    if (!plan.policy.paidAllowed) {
      return { ...result, skipped: `Budget mode ${plan.mode}: no paid X Intents call this run (${plan.limiting ?? 'no budget is set'})` };
    }
    if (enrichPass && (plan.mode !== 'normal' || plan.policy.maxCounterCases === 0)) {
      // The claim is once per draft: a pass that could not do the Stage C work must not use it up.
      return { ...result, skipped: `Budget mode ${plan.mode}: Stage C work is not allowed now${plan.policy.maxCounterCases === 0 ? ' (counter-cases blocked)' : ''}; the drafts stay unclaimed for a later pass` };
    }
    if (!enrichPass) {
      groups = INTENT_GROUPS.filter((g) => plan.policy.scanGroups.includes(g));
      if (plan.allowanceUsd !== null) groups = groups.slice(0, Math.floor(plan.allowanceUsd / Math.max(0.01, plan.scanEstimateUsd)));
      if (!groups.length) {
        return { ...result, skipped: `Budget: this run's share ($${(plan.allowanceUsd ?? 0).toFixed(2)}) does not cover one scan (about $${plan.scanEstimateUsd.toFixed(2)})` };
      }
      result.budget.skippedGroups = INTENT_GROUPS.filter((g) => !groups.includes(g));
    }
  } else if (plan) {
    result.budget = { enforce, mode: plan.mode, limiting: plan.limiting, allowanceUsd: plan.allowanceUsd, heldUsd: 0, skippedGroups: [], refused: 0, notes: [...plan.notes] };
  }

  // `callsBefore` is the count from earlier runs only; the cap maths use it. `callsToday` is what the run reports.
  const callsBefore = await store.grokCallsToday(chainId);
  result.callsToday = callsBefore;
  if (callsBefore + (enrichPass ? 1 : groups.length) > config.dailyCallCap) {
    return { ...result, skipped: `The daily Grok call cap (${config.dailyCallCap}) would be passed: ${callsBefore} used today` };
  }
  const runId = target ? target.id : await store.startRun(chainId, config.intervalHours, groups.length);
  if (!runId) return { ...result, skipped: 'another run started first' };
  result.runId = runId;

  // Audit 2: every HTTP attempt (retries and the backup key included) first takes a daily-cap slot and, when enforcing,
  // a spending hold of the call's estimate. A refused attempt sends nothing. Slots and the allowance are taken before
  // any await, so concurrent attempts cannot share the last one. Off: usage is only recorded, as before.
  let allowanceLeft = enforce && plan?.allowanceUsd != null ? plan.allowanceUsd : Infinity;
  let budgetStop = false;
  // result.grokCalls counts granted attempts; the cap left is shared by every call of the run.
  let capLeft = Math.max(0, config.dailyCallCap - callsBefore);
  const unhold = async (holdId: string | null) => {
    if (holdId && deps.budget) await deps.budget.release(holdId).catch((error) => { result.errors.push(`budget release failed: ${message(error)}`); });
  };
  const usage = (feature: XIntentsFeature, holdId: string | null, estimateUsd: number) =>
    deps.budget?.reporter(feature, { runId, holdId, estimateUsd });
  type Call = { control: GrokCallControl; attempts: number; refused: 'cap' | 'budget' | null; holdsSlot: boolean };
  // Counter-case calls planned but not granted yet: Stage C shadow calls (low priority) leave them their cap slots and
  // their share of the allowance, so turning the shadow on never costs a draft its counter-case.
  let counterPending = 0;
  // Pre-live audit 1.7: every granted attempt is written to the run row before the request goes out, so a run that
  // dies part way leaves its attempts counted toward the daily cap. An attempt that cannot be recorded is not sent.
  let attemptSeq = 0;
  const recordAttempt = async (): Promise<boolean> => {
    const seq = ++attemptSeq;
    try {
      if (enrichStore) {
        // Added to the scan's count (grok_calls + 1): a sequence from 1 would sit under it and count nothing.
        if (await enrichStore.addGrokAttempt(chainId, runId)) return true;
        result.errors.push(`could not record the Grok attempt: run ${runId} was not found`);
        return false;
      }
      await store.recordGrokAttempt(chainId, runId, seq);
      return true;
    } catch (error) {
      result.errors.push(`could not record the Grok attempt: ${message(error)}`);
      return false;
    }
  };
  const releaseSlot = (c: Call) => {
    if (!c.holdsSlot) return;
    c.holdsSlot = false;
    counterPending = Math.max(0, counterPending - 1);
  };
  type CallOptions = { lowPriority?: boolean; reservedSlot?: boolean; sink?: ResearchCost };
  /** One Grok call's control: its deadline and its per-attempt gate. `attempts` and `refused` say what happened. */
  const call = (feature: XIntentsFeature, estimate: number, deadlineMs: number, opts: CallOptions = {}): Call => {
    const remaining = deadlineMs - (deps.now().getTime() - started);
    const c: Call = { attempts: 0, refused: null, control: {}, holdsSlot: Boolean(opts.reservedSlot) };
    // Every attempt's cost (billed, estimated or unknown) is added to the sink, with or without budget hooks.
    const tracked = (inner: XaiUsageReporter | undefined): XaiUsageReporter | undefined => (opts.sink
      ? async (event) => {
        const cost = attemptCost(event, estimate);
        const sink = opts.sink as ResearchCost;
        sink.attempts += 1;
        if (cost.source === 'billed') sink.billedUsd += cost.usd;
        else if (cost.source === 'estimated') sink.estimatedUsd += cost.usd;
        else if (cost.source === 'unknown') sink.unknownAttempts += 1;
        await inner?.(event);
      }
      : inner);
    const gate: AttemptGate = async () => {
      const keep = opts.lowPriority ? counterPending : 0;
      if (capLeft - keep <= 0) {
        c.refused = 'cap';
        return { ok: false, reason: opts.lowPriority && capLeft > 0
          ? 'the Grok calls left today are kept for counter-cases' : `the daily Grok call cap (${config.dailyCallCap}) is used up` };
      }
      capLeft -= 1;
      if (!deps.budget || !enforce) {
        if (!(await recordAttempt())) {
          capLeft += 1;
          c.refused = 'cap';
          return { ok: false, reason: 'the attempt could not be counted, so it was not sent' };
        }
        c.attempts += 1;
        result.grokCalls += 1;
        releaseSlot(c);
        return { ok: true, onUsage: tracked(usage(feature, null, estimate)) };
      }
      const keepUsd = opts.lowPriority ? counterPending * counterEstimate : 0;
      if (budgetStop || estimate > allowanceLeft - keepUsd + 1e-9) {
        capLeft += 1;
        c.refused = 'budget';
        return { ok: false, reason: `budget: $${estimate.toFixed(2)} does not fit this run's allowance` };
      }
      allowanceLeft -= estimate;
      // Counted before held: a hold released with no attempt recorded would stay counted as unreconciled.
      if (!(await recordAttempt())) {
        capLeft += 1;
        allowanceLeft += estimate;
        c.refused = 'cap';
        return { ok: false, reason: 'the attempt could not be counted, so it was not sent' };
      }
      const holdId = await deps.budget.reserve(feature, estimate, runId).catch((error) => {
        result.errors.push(`budget hold failed: ${message(error)}`);
        return null;
      });
      if (!holdId) {
        capLeft += 1;
        allowanceLeft += estimate;
        c.refused = 'budget';
        return { ok: false, reason: `budget: a $${estimate.toFixed(2)} hold would pass a limit` };
      }
      if (result.budget) result.budget.heldUsd = Math.round((result.budget.heldUsd + estimate) * 1e6) / 1e6;
      c.attempts += 1;
      result.grokCalls += 1;
      releaseSlot(c);
      return { ok: true, onUsage: tracked(usage(feature, holdId, estimate)), settle: () => unhold(holdId) };
    };
    c.control = { signal: AbortSignal.timeout(Math.max(1, remaining)), onUsage: tracked(usage(feature, null, estimate)), beforeAttempt: gate };
    return c;
  };
  /** A call refused before any attempt made no request: a budget refusal (or the cap), not a provider failure. */
  const refusedOutright = (c: Call) => c.attempts === 0 && c.refused !== null;
  const scanEstimate = plan?.scanEstimateUsd ?? 0;
  const counterEstimate = plan?.counterEstimateUsd ?? 0;

  try {
    if (!enrichPass) result.expired = await store.expireOldDrafts(chainId).catch((error) => { result.errors.push(`expire: ${message(error)}`); return 0; });

    // Scan pass: steps 1 to 6 below. Enrich pass: the last scan's drafts, claimed once, in their place.
    const scanned: { candidate: RawIntentCandidate; model: string }[] = [];
    /** Post ids the API cited, per group: only these are timed (a model-written id would give a made-up time). */
    const apiPostIds = new Map<IntentGroup, Set<string>>();
    /** Groups whose scan failed (or returned nothing usable): their live intents cannot be verified this run. */
    const failedGroups = new Set<IntentGroup>();
    const live = new Set(await store.liveIntentQuestions(chainId));
    let ranked: Draft[] = [];
    let qualities: (QualityResult | undefined)[] = [];
    let liveIntents: LiveIntentHeat[] | null = null;
    const seen = new Map<string, HeatScore>();
    /** Enrich pass: the stored row behind each claimed draft. */
    const storedIdOf = new Map<Draft, string>();
    if (enrichStore && target) {
      const claimed = await enrichStore.claimDraftsForEnrich(chainId, target, now.toISOString());
      const drafts: Draft[] = [];
      const evidenceOf = new Map<Draft, IntentEvidence>();
      for (const x of claimed) {
        const d = draftFromStored(x);
        if (!d || !x.evidence) {
          result.errors.push(`enrich: draft ${x.id} has no discovery evidence`);
          continue;
        }
        drafts.push(d);
        storedIdOf.set(d, x.id);
        evidenceOf.set(d, x.evidence);
        // Older rows kept no grounded ids: their scan citations stay untimed (momentum reads the baseline alone).
        const ids = apiPostIds.get(x.group) ?? new Set<string>();
        for (const id of x.evidence.groundedPostIds ?? []) ids.add(id);
        apiPostIds.set(x.group, ids);
      }
      if (!drafts.length) return { ...result, skipped: "nothing to enrich: the last scan run's drafts are already claimed, decided or have no evidence" };
      ranked = rankDrafts(drafts);
      // Scored again now, as the scan scored them; the scan's equivalence check is reused, not repeated.
      qualities = ranked.map((d) => (config.qualityShadow ? scoreQuality({
        candidate: d.candidate, heat: d.heat, venue: d.venue, venueSearchComplete: d.venueComplete, now,
        equivalence: evidenceOf.get(d)?.quality?.equivalence ?? null,
        momentum: momentumOf(windowCounts(d.candidate.citations, now, apiPostIds.get(d.candidate.group))),
      }) : undefined));
    } else {
      // 1. Scan the groups at once (each call takes about two minutes). A group whose hold is refused is not scanned.
      const budgetSkipped = new Set<IntentGroup>();
      const scanOne = async (group: IntentGroup): Promise<ScanResult | null> => {
        const c = call('x-intents.scan', scanEstimate, SCAN_TIME_BUDGET_MS);
        const out = await deps.scanGroup(group, c.control);
        if (refusedOutright(c)) {
          // No request was made: the group is unseen this run, never failed.
          budgetSkipped.add(group);
          if (result.budget) result.budget.refused += 1;
          return null;
        }
        return out;
      };
      const scans = await Promise.allSettled(groups.map(scanOne));
      if (result.budget && budgetSkipped.size) result.budget.skippedGroups.push(...groups.filter((g) => budgetSkipped.has(g)));
      scans.forEach((outcome, i) => {
        const group = groups[i];
        if (outcome.status === 'fulfilled' && outcome.value === null) return; // not scanned for budget: unseen, not failed
        if (outcome.status === 'rejected') {
          result.errors.push(`${group}: scan failed: ${message(outcome.reason)}`);
          failedGroups.add(group);
          return;
        }
        const value = outcome.value as ScanResult;
        // No usable topics (an unparseable reply, or every item malformed): nothing in this group could be verified.
        if (!value.candidates.length) failedGroups.add(group);
        result.errors.push(...value.errors);
        apiPostIds.set(group, new Set((value.apiCitations ?? []).map((c) => statusIdOf(c.url)).filter((id): id is string => id !== null)));
        result.groups[group].scanned = value.candidates.length;
        for (const candidate of value.candidates) scanned.push({ candidate: { ...candidate, group }, model: value.model ?? 'unknown' });
      });

      // 2. Validate (rules, idea 9 and 3). A question accepted earlier in this batch counts as live.
      // One price market per coin, threshold and time, however worded (another threshold is a ladder step and stays).
      const priceTwins = new Map<string, string>();
      for (const p of await store.livePriceIntents(chainId)) {
        const key = priceTwinKey(p);
        if (key && !priceTwins.has(key)) priceTwins.set(key, `${p.status} intent ${p.id}`);
      }
      const valid: { candidate: RawIntentCandidate; model: string }[] = [];
      for (const scannedItem of scanned) {
        let item = scannedItem;
        const check = validateCandidate(item.candidate, {
          now, network, liveQuestions: live, blockedElectionCountries: config.blockedElectionCountries,
        });
        if (!check.ok) {
          result.rejected.push({ group: item.candidate.group, question: item.candidate.question, reasons: check.reasons });
          continue;
        }
        // A price draft that passed is stored with wording written from its oracle parameters (asset, threshold, exact
        // UTC time), so the question and rule say exactly what settles it. One whose text contradicted them was refused.
        const twinKey = priceTwinKey(item.candidate);
        const twin = twinKey ? priceTwins.get(twinKey) : undefined;
        if (twin) {
          result.rejected.push({
            group: item.candidate.group, question: item.candidate.question,
            reasons: [`duplicate price market: same coin, threshold and time as ${twin}`],
          });
          continue;
        }
        if (item.candidate.kind === 'price') {
          const canon = canonicalPriceWording(item.candidate);
          if (canon) {
            if (live.has(canon.question.toLowerCase())) {
              result.rejected.push({ group: item.candidate.group, question: item.candidate.question, reasons: ['duplicate of a live intent'] });
              continue;
            }
            item = { ...item, candidate: { ...item.candidate, ...canon } };
          }
        }
        if (twinKey) priceTwins.set(twinKey, 'an earlier draft in this run');
        live.add(item.candidate.question.trim().toLowerCase());
        result.groups[item.candidate.group].valid += 1;
        valid.push(item);
      }

      // 3. Ladders, heat, venue check.
      const modelOf = new Map(valid.map((v) => [v.candidate, v.model]));
      const { items, overflow } = assignLadders(valid.map((v) => v.candidate), deps.newId ?? randomUUID);
      for (const c of overflow) result.rejected.push({ group: c.group, question: c.question, reasons: [`ladder has more than ${MAX_LADDER_STEPS} steps`] });
      const drafts: Draft[] = await mapLimit(items, CONCURRENCY, async (item) => {
        let venue: VenueMatch | null = null;
        let venueComplete = false;
        try {
          const check = await deps.checkVenues(item.candidate);
          venue = check.match;
          venueComplete = check.complete;
          if (!check.complete) result.errors.push(`venue search incomplete for "${short(item.candidate.topic)}": "First on Probex" is not proven`);
        } catch (error) {
          result.errors.push(`venue check failed for "${short(item.candidate.topic)}": ${message(error)}`);
        }
        return { ...item, heat: scoreHeat(item.candidate.heatInputs), model: modelOf.get(item.candidate) ?? 'unknown', venue, venueComplete, counter: null };
      });

      // 4. Rank: coordinated last, then heat (a ladder ranks by its hottest step and its steps stay together).
      ranked = rankDrafts(drafts);

      // 5. Shadow quality (X_INTENTS_QUALITY_SCORE=shadow): the equivalent-market check (spec 2.5) compares each draft with
      // existing intents and with the drafts before it in this run, and the score is recorded. It drops nothing.
      let existing: ExistingIntent[] = [];
      if (config.qualityShadow && store.intentsForEquivalence) {
        try {
          existing = await store.intentsForEquivalence(chainId, DEFAULT_REJECTED_WINDOW_DAYS);
        } catch (error) {
          result.errors.push(`equivalence check: could not read existing intents: ${message(error)}`);
        }
      }
      const earlier: ExistingIntent[] = [];
      qualities = ranked.map((d, i) => {
        if (!config.qualityShadow) return undefined;
        const c = d.candidate;
        const equivalence = findEquivalent(c, [...existing, ...earlier], { now });
        earlier.push({ ...c, id: `batch-${i + 1}`, status: 'batch' });
        const quality = scoreQuality({
          candidate: c, heat: d.heat, venue: d.venue, venueSearchComplete: d.venueComplete, now, equivalence,
          // Free: the cited posts' own times, read from their ids (spec 2.2, 4.4).
          momentum: momentumOf(windowCounts(c.citations, now, apiPostIds.get(c.group))),
        });
        result.quality = { ...result.quality, [quality.decision]: (result.quality?.[quality.decision] ?? 0) + 1 };
        return quality;
      });

      // 6. Live intents for the re-score (step 10), matched to this run's scans now, so the targeted recheck of the ones
      // no scan saw can run beside the counter-cases.
      try {
        liveIntents = await store.liveIntentsForRescore(chainId);
      } catch (error) {
        result.errors.push(`re-score: ${message(error)}`);
      }
      const fresh = scanned.map((s) => ({ c: s.candidate, heat: scoreHeat(s.candidate.heatInputs) }));
      for (const intent of liveIntents ?? []) {
        let best: { score: number; heat: HeatScore } | null = null;
        for (const f of fresh) {
          const score = f.c.topic.trim().toLowerCase() === intent.topic.trim().toLowerCase() ? 1 : matchScore(intent.question, f.c.question);
          if (score >= MIN_OVERLAP && (!best || score > best.score || (score === best.score && f.heat.heat > best.heat.heat))) best = { score, heat: f.heat };
        }
        if (best) seen.set(intent.id, best.heat);
      }
    }

    // 7. Counter-cases for the top drafts, in parallel. Each call takes one unit of the per-run limit and the daily
    // cap (a failed call still counts), and none starts once the time budget is spent. Drafts without one are stored
    // with counterCase null; a later run fills them (step 9).
    const modeCap = enforce ? plan?.policy.maxCounterCases ?? null : null;
    let perRunLeft = modeCap === null ? config.maxPerRun : Math.min(config.maxPerRun, modeCap);
    // Every scan attempt (retries included) already took its slot of the day's cap in the gate.
    // No call starts without MIN_CALL_HEADROOM_MS left before GROK_DEADLINE_MS: a call cut off there may still be billed.
    const outOfTime = () => deps.now().getTime() - started >= Math.min(timeBudget, LAST_CALL_START_MS);
    const takeCall = (): 'ok' | 'calls' | 'time' => {
      if (perRunLeft <= 0 || capLeft <= 0 || budgetStop) return 'calls';
      if (outOfTime()) return 'time';
      perRunLeft -= 1;
      return 'ok';
    };
    /** `reserved`: one of this run's planned counter-cases, whose cap slot and allowance shadow work must leave alone. */
    const counterCase = async (candidate: RawIntentCandidate, reserved = false): Promise<CounterCase | null> => {
      const take = takeCall();
      if (take === 'time') result.skippedForTime += 1;
      if (take !== 'ok') {
        if (reserved) counterPending = Math.max(0, counterPending - 1);
        return null;
      }
      const c = call('x-intents.counter-case', counterEstimate, GROK_DEADLINE_MS, { reservedSlot: reserved });
      try {
        return await deps.writeCounterCase(candidate, c.control);
      } catch (error) {
        result.errors.push(`counter-case failed for "${short(candidate.topic)}": ${message(error)}`);
        return null;
      } finally {
        releaseSlot(c);
        if (refusedOutright(c)) {
          // Nothing was sent: give the per-run slot back; out of budget, start no further counter-case this run.
          perRunLeft += 1;
          if (c.refused === 'budget') {
            budgetStop = true;
            if (result.budget) result.budget.refused += 1;
          }
        }
      }
    };
    // Enrich pass: a draft that already has a counter-case is not argued again.
    const firstBatch = ranked.filter((d) => !d.counter).slice(0, Math.max(0, perRunLeft));
    counterPending = firstBatch.length;

    // Stage C paid work (spec phase 20, stage 2), off by default. Every call is low priority in the gate, starts only
    // inside the time budget, and never throws into the run: a refusal, a failure or no time is recorded as such.
    const estimateOf = (feature: XIntentsFeature) => plan?.estimates?.[feature] ?? 0;
    const refusal = (c: Call) => (c.refused === 'cap'
      ? 'no Grok call left for shadow work (the daily cap, or calls kept for counter-cases)'
      : 'the budget did not allow it');
    type Paid<T> = { status: 'done'; value: T } | { status: 'failed'; error: string } | { status: 'refused'; reason: string } | { status: 'skipped_for_time' };
    const paid = async <T>(feature: XIntentsFeature, sink: ResearchCost, fn: (control: GrokCallControl) => Promise<T>): Promise<Paid<T>> => {
      if (outOfTime()) return { status: 'skipped_for_time' };
      const c = call(feature, estimateOf(feature), GROK_DEADLINE_MS, { lowPriority: true, sink });
      let value: T;
      try {
        value = await fn(c.control);
      } catch (error) {
        return refusedOutright(c) ? { status: 'refused', reason: refusal(c) } : { status: 'failed', error: message(error) };
      }
      // A module that catches its own errors still made no request when the gate refused the first attempt.
      return refusedOutright(c) ? { status: 'refused', reason: refusal(c) } : { status: 'done', value };
    };
    // Enforcing: optional Stage C work runs only in normal mode, and not when the per-candidate cap already stops
    // counter-cases (maxCounterCases 0). Record-only runs are unaffected.
    const shadowAllowed = !enforce || (plan?.mode === 'normal' && plan.policy.maxCounterCases !== 0);
    const shadowWanted = Boolean((config.shadow?.enrich && config.qualityShadow) || config.shadow?.recheck) && Boolean(deps.shadow);
    if (shadowWanted && !shadowAllowed && result.budget) {
      result.budget.notes.push(`Stage C shadow work skipped: budget mode ${plan?.mode}${plan?.policy.maxCounterCases === 0 ? ', counter-cases blocked' : ''}`);
    }
    // X_INTENTS_ENRICH_PASS: the scan leaves the enrichment to the enrich pass, which has a time budget of its own.
    const deferred = !enrichPass && Boolean(config.shadow?.enrichPass) && Boolean(config.shadow?.enrich && config.qualityShadow && deps.shadow);
    if (deferred) {
      result.shadowDeferred = true;
      result.budget?.notes.push('Stage C shadow work left to the enrich pass (X_INTENTS_ENRICH_PASS)');
    }
    const shadowOn = shadowAllowed && !deferred && Boolean(config.shadow?.enrich && config.qualityShadow && deps.shadow);
    const recheckOn = shadowAllowed && !enrichPass && Boolean(config.shadow?.recheck && deps.shadow);

    const runShadow = async (): Promise<Map<Draft, ShadowEvidence>> => {
      const out = new Map<Draft, ShadowEvidence>();
      if (!shadowOn) return out;
      const shadow = deps.shadow as ShadowDeps;
      const n = config.shadow?.shortlist ?? 3;
      const t: NonNullable<XIntentsRunResult['shadow']> = {
        shortlistSize: n, current: [], shadow: [], calls: 0, done: 0, failed: 0, refused: 0, skippedForTime: 0, cost: noCost(),
      };
      result.shadow = t;
      const tally = (step: { status: string }) => {
        if (step.status === 'done') t.done += 1;
        else if (step.status === 'failed') t.failed += 1;
        else if (step.status === 'refused') t.refused += 1;
        else if (step.status === 'skipped_for_time') t.skippedForTime += 1;
      };
      const entry = (d: Draft, q: QualityResult | undefined, review: ShortlistEntry['review']): ShortlistEntry => ({
        topic: d.candidate.topic, question: d.candidate.question, heat: d.heat.heat,
        lower: q?.lower ?? null, upper: q?.upper ?? null, decision: q?.decision ?? null, review,
      });
      try {
        // Shortlist by the discovery-only score (activity estimates, duplicate checks, settlement terms).
        const picked = shortlistOf(ranked.map((d, i) => ({ d, i, quality: qualities[i] as QualityResult })), n);
        t.current = ranked.slice(0, n).map((d, i) => entry(d, qualities[i], null));

        // The 7-day baseline: one x-only call per group for its shortlisted topics.
        const byGroup = new Map<IntentGroup, typeof picked>();
        for (const p of picked) byGroup.set(p.d.candidate.group, [...(byGroup.get(p.d.candidate.group) ?? []), p]);
        const baselineWork = Promise.all([...byGroup].map(async ([group, items]) => {
          const sink = noCost();
          const step = await paid('x-intents.baseline', sink,
            (control) => shadow.sampleBaseline(items.map((p) => ({ topic: p.d.candidate.topic, question: p.d.candidate.question })), control));
          const mapped: ShadowStep<Map<number, { url: string }[]>> = step.status === 'done'
            ? (step.value.ok ? { status: 'done', value: step.value.posts } : { status: 'failed', error: step.value.error })
            : step;
          tally(mapped);
          return [group, { step: mapped, sink, items }] as const;
        }));

        const enrichOne = async (p: (typeof picked)[number]) => {
          const c = p.d.candidate;
          const sink = noCost();
          const [debateStep, sourceStep] = await Promise.all([
            paid('x-intents.debate', sink, (control) => shadow.extractDebate(c, control)),
            c.kind === 'price'
              ? Promise.resolve({ status: 'not_applicable', reason: 'settled by the price oracle; no source check' } as const)
              : paid('x-intents.source-check', sink, (control) => shadow.checkSource(c, control)),
          ]);
          const debate: ShadowEvidence['debate'] = debateStep.status === 'done'
            ? (debateStep.value.ok
              ? { status: 'done', value: {
                extraction: debateStep.value.debate, assessment: assessDebate(debateStep.value.debate),
                authors: sideAuthors(debateStep.value.debate, debateStep.value.apiCitations), outcome: outcomeSupport(debateStep.value.debate),
              } }
              : { status: 'failed', error: debateStep.value.error })
            : debateStep;
          const sourceCheck: ShadowEvidence['sourceCheck'] = sourceStep.status === 'done'
            ? (!sourceStep.value.ok
              ? { status: 'failed', error: sourceStep.value.error }
              : sourceStep.value.check
                ? { status: 'done', value: sourceStep.value.check }
                : { status: 'not_applicable', reason: 'skipped' in sourceStep.value ? sourceStep.value.skipped : 'no source check' })
            : sourceStep;
          tally(debate);
          tally(sourceCheck);
          const extraction = debate.status === 'done' ? debate.value.extraction : null;
          const check = sourceCheck.status === 'done' ? sourceCheck.value : null;
          // The independent review reads the debate and the source check when they exist, and says when they do not.
          const reviewStep = await paid('x-intents.review', sink, (control) => shadow.reviewDraft(c, {
            now, debate: extraction, venue: p.d.venue, venueSearchComplete: p.d.venueComplete, sourceCheck: check,
          }, control, {
            // A rewrite may keep the draft's own question (a rule-only change): it is not a duplicate of itself.
            now, network, liveQuestions: new Set([...live].filter((q) => q !== c.question.trim().toLowerCase())),
            blockedElectionCountries: config.blockedElectionCountries,
          }));
          const review: ShadowEvidence['review'] = reviewStep.status === 'done'
            ? (reviewStep.value.ok
              ? { status: 'done', value: {
                final: reviewStep.value.final,
                reasons: (reviewStep.value.second ?? reviewStep.value.first).finalReasons,
                // Recorded only: a rewrite never replaces the stored question or rule.
                suggestedRewrite: reviewStep.value.first.rewrite,
                rewriteRefused: reviewStep.value.rewrite?.refused.length ? reviewStep.value.rewrite.refused : null,
              } }
              : { status: 'failed', error: reviewStep.value.error })
            : reviewStep;
          tally(review);
          return { p, sink, debate, sourceCheck, review, extraction, check };
        };
        const [enriched, baselines] = await Promise.all([mapLimit(picked, SHADOW_CONCURRENCY, enrichOne), baselineWork]);
        const baselineOf = new Map(baselines);

        const scored = enriched.map((e) => {
          const c = e.p.d.candidate;
          const b = baselineOf.get(c.group);
          const index = b ? b.items.indexOf(e.p) : -1;
          const posts = b && b.step.status === 'done' ? b.step.value.get(index) ?? [] : [];
          const grounded = new Set([...(apiPostIds.get(c.group) ?? []), ...posts.map((x) => statusIdOf(x.url)).filter((id): id is string => id !== null)]);
          const momentum = momentumOf(windowCounts([...c.citations, ...posts], now, grounded));
          const quality = scoreQuality({
            candidate: c, heat: e.p.d.heat, venue: e.p.d.venue, venueSearchComplete: e.p.d.venueComplete, now,
            equivalence: qualities[e.p.i]?.equivalence ?? null, momentum, debate: e.extraction, sourceCheck: e.check,
          });
          // The group's baseline call is shared: its cost is split evenly over the group's shortlisted drafts.
          const share = b ? b.items.length : 1;
          const cost: ResearchCost = {
            attempts: e.sink.attempts + (b ? b.sink.attempts / share : 0),
            billedUsd: e.sink.billedUsd + (b ? b.sink.billedUsd / share : 0),
            estimatedUsd: e.sink.estimatedUsd + (b ? b.sink.estimatedUsd / share : 0),
            unknownAttempts: e.sink.unknownAttempts + (b ? b.sink.unknownAttempts / share : 0),
          };
          const baseline: ShadowEvidence['momentum']['baseline'] = !b ? { status: 'not_applicable', reason: 'no baseline for this group' }
            : b.step.status === 'done' ? { status: 'done', value: { posts: posts.length } } : b.step;
          return {
            e, quality, cost, review: e.review.status === 'done' ? e.review.value.final : null,
            momentum: { source: posts.length ? 'scan citations and the 7-day baseline' : 'scan citations', baseline, value: momentum } as ShadowEvidence['momentum'],
          };
        });
        const ranking = rankShadow(scored);
        ranking.forEach((r, k) => {
          out.set(r.e.p.d, {
            version: SHADOW_VERSION, at: now.toISOString(), currentRank: r.e.p.i + 1, shadowRank: k + 1,
            debate: r.e.debate, sourceCheck: r.e.sourceCheck, review: r.e.review, momentum: r.momentum, quality: r.quality, cost: r.cost,
          });
        });
        t.shadow = ranking.map((r) => entry(r.e.p.d, r.quality, r.review));
        t.current = t.current.map((x, i) => ({ ...x, review: out.get(ranked[i])?.review.status === 'done'
          ? (out.get(ranked[i])?.review as { value: { final: ShortlistEntry['review'] } }).value.final : null }));
        for (const sink of [...enriched.map((e) => e.sink), ...baselines.map(([, b]) => b.sink)]) {
          t.cost.attempts += sink.attempts;
          t.cost.billedUsd += sink.billedUsd;
          t.cost.estimatedUsd += sink.estimatedUsd;
          t.cost.unknownAttempts += sink.unknownAttempts;
        }
        t.calls = t.cost.attempts;
      } catch (error) {
        result.errors.push(`shadow enrichment: ${message(error)}`);
      }
      return out;
    };

    const runRechecks = async (): Promise<Map<string, Paid<RecheckOutcome>>> => {
      const out = new Map<string, Paid<RecheckOutcome>>();
      if (!recheckOn || !liveIntents) return out;
      const shadow = deps.shadow as ShadowDeps;
      try {
        const intents: RecheckIntent[] = liveIntents.map((i) => ({
          ...i, status: i.status ?? 'approved', lastVerifiedAt: i.lastVerifiedAt ?? null, lastVerifyFailedAt: i.lastVerifyFailedAt ?? null,
        }));
        const picks = pickRechecks(intents, { seenIds: new Set(seen.keys()), failedGroups, now });
        result.recheck = { picked: picks.length, observed: 0, noEvidence: 0, failed: 0, refused: 0, skippedForTime: 0 };
        await mapLimit(picks, SHADOW_CONCURRENCY, async (intent) => {
          out.set(intent.id, await paid('x-intents.recheck', noCost(), (control) => shadow.recheckIntent(intent, control)));
        });
      } catch (error) {
        result.errors.push(`recheck: ${message(error)}`);
      }
      return out;
    };

    const newCounters = new Set<Draft>();
    const [, shadowOut, rechecks] = await Promise.all([
      mapLimit(firstBatch, CONCURRENCY, async (d) => {
        d.counter = await counterCase(d.candidate, true);
        if (d.counter) {
          result.counterCases += 1;
          newCounters.add(d);
        }
      }),
      runShadow(),
      runRechecks(),
    ]);

    // Enrich pass: write back onto the claimed rows (each only while still a draft), then stop: nothing is inserted,
    // backfilled or re-scored, and the scan's run row keeps its own summary.
    if (enrichStore) {
      const write = async (what: string, id: string, fn: () => Promise<boolean>) => {
        try {
          if (!(await fn())) result.errors.push(`enrich: ${what} not stored for ${id}: it is no longer a fresh draft`);
        } catch (error) {
          result.errors.push(`enrich: ${what} not stored for ${id}: ${message(error)}`);
        }
      };
      for (const d of newCounters) {
        const id = storedIdOf.get(d) as string;
        const counter = d.counter as CounterCase;
        await write('counter-case', id, () => store.setCounterCase(chainId, id, counter.text, counter.citations));
      }
      for (const [d, evidence] of shadowOut) {
        const id = storedIdOf.get(d) as string;
        await write('shadow evidence', id, () => (enrichStore as EnrichStore).setShadowEvidence(chainId, id, evidence));
      }
      result.callsToday = callsBefore + result.grokCalls;
      return result;
    }

    // 8. Store, in the current order. The shadow evidence rides in the draft's evidence; nothing else changes.
    const rows: NewIntentDraft[] = ranked.map((d, i) => {
      const c = d.candidate;
      return {
        chainId, group: c.group, kind: c.kind, category: categoryFor(c), ladderId: d.ladderId, ladderStep: d.ladderStep,
        topic: c.topic, question: c.question, rule: c.rule, ifUnclear: c.ifUnclear, deadline: c.deadline,
        deadlineTime: c.deadlineTime ?? null, sourceName: c.sourceName, sourceUrl: c.sourceUrl, symbol: c.symbol ?? null,
        threshold: c.threshold ?? null, watchWord: c.watchWord ?? null, heat: d.heat.heat, heatFlags: d.heat.flags,
        xLean: c.xLean, xLeanState: c.xLeanState, approxPosts: c.heatInputs.approxPosts, venue: d.venue, counterCase: d.counter?.text ?? null,
        // Discovery and counter-case citations stay apart (plan 1.4); the settlement source is its own field.
        citations: c.citations, counterCitations: d.counter?.citations ?? [],
        evidence: buildEvidence(c, d.heat, d.model, now, qualities[i], shadowOut.get(d), {
          venueSearchComplete: d.venueComplete, scanRunId: runId,
          groundedPostIds: c.citations.map((x) => statusIdOf(x.url)).filter((id): id is string => id !== null && Boolean(apiPostIds.get(c.group)?.has(id))),
        }), model: d.model,
      };
    });
    result.drafted = rows.length;
    const stored = rows.length ? await store.insertIntentDrafts(chainId, rows, now) : [];
    result.stored = stored.length;
    if (stored.length < config.targetPerRun) {
      result.belowTarget = `stored ${stored.length} of the ${config.targetPerRun}-draft target (${scanned.length} topics scanned, ${result.rejected.length} rejected)`;
    }
    for (const s of stored) if (result.groups[s.group]) result.groups[s.group].stored += 1;

    // 9. Backfill: earlier fresh drafts still without a counter-case, while calls and time remain. Never fails the run.
    const backfillAllowed = !enforce || Boolean(plan?.policy.backfill);
    if (backfillAllowed && !budgetStop && perRunLeft > 0 && capLeft > 0 && !outOfTime()) {
      try {
        const storedIds = new Set(stored.map((s) => s.id));
        const missing = (await store.draftsMissingCounterCase(chainId, Math.min(perRunLeft, capLeft) + storedIds.size))
          .filter((x) => !storedIds.has(x.id));
        await mapLimit(missing, CONCURRENCY, async (intent) => {
          const counter = await counterCase(intentAsCandidate(intent));
          if (!counter) return;
          if (await store.setCounterCase(chainId, intent.id, counter.text, counter.citations)) result.backfilled += 1;
        });
      } catch (error) {
        result.errors.push(`counter-case backfill: ${message(error)}`);
      }
    }

    // 10. Re-score live intents (idea 8, plan 1.5). Never fails the run. Seen: new heat, active or cooling. Its group's
    // scan failed: unknown. Not seen: the targeted recheck's answer when one ran (X_INTENTS_RECHECK); otherwise, or when
    // it was refused or out of time, heat kept, awaiting_update, then stale after STALE_AFTER_MS. A recheck that failed
    // at the provider is unknown with its time. Not being seen never makes an intent inactive.
    if (liveIntents) {
      try {
        const at = now.toISOString();
        for (const intent of liveIntents) {
          const heat = seen.get(intent.id);
          if (heat) {
            const peak = Math.max(intent.peakHeat, heat.heat);
            await store.recordObservation(chainId, intent.id, {
              heat: heat.heat, flags: heat.flags, state: isCooling(heat.heat, peak) ? 'cooling' : 'active', at,
              history: [...intent.heatHistory, { at, heat: heat.heat }],
            });
            result.rescored += 1;
            continue;
          }
          if (failedGroups.has(intent.group)) {
            await store.recordActivityState(chainId, intent.id, 'unknown', at);
            result.verifyFailed += 1;
            continue;
          }
          const r = rechecks.get(intent.id);
          const tally = result.recheck;
          if (r?.status === 'done') {
            const action = recheckAction(intent, r.value, now);
            if (action.record === 'observation') {
              await store.recordObservation(chainId, intent.id, { heat: action.heat, flags: action.flags, state: action.state, at: action.at, history: action.history });
              result.rescored += 1;
              if (tally) tally.observed += 1;
            } else {
              await store.recordActivityState(chainId, intent.id, action.state, action.failedAt, action.verifiedAt);
              if (action.state === 'unknown') {
                result.verifyFailed += 1;
                if (tally) tally.failed += 1;
              } else {
                result.unseen += 1;
                if (tally) tally.noEvidence += 1;
              }
            }
            continue;
          }
          if (r?.status === 'failed') {
            await store.recordActivityState(chainId, intent.id, 'unknown', at);
            result.verifyFailed += 1;
            if (tally) tally.failed += 1;
            continue;
          }
          if (tally && r?.status === 'refused') tally.refused += 1;
          if (tally && r?.status === 'skipped_for_time') tally.skippedForTime += 1;
          const stale = now.getTime() - Date.parse(intent.lastObservedAt) >= STALE_AFTER_MS;
          await store.recordActivityState(chainId, intent.id, stale ? 'stale' : 'awaiting_update', null);
          result.unseen += 1;
        }
      } catch (error) {
        result.errors.push(`re-score: ${message(error)}`);
      }
    }
    result.callsToday = callsBefore + result.grokCalls;
    return result;
  } catch (error) {
    result.errors.push(`run failed: ${message(error)}`);
    throw error;
  } finally {
    // The enrich pass leaves the scan's summary as it was; its attempts are already on the row.
    if (!enrichPass) await store.finishRun(chainId, runId, {
      grokCalls: result.grokCalls, drafted: result.stored, rejected: result.rejected, errors: result.errors,
    }).catch(() => undefined);
  }
}
