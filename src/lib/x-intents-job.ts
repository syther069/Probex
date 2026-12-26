/**
 * X Intents job (plan T5; spec section 4). One run per interval on the active network:
 *   guards (interval, daily Grok call cap) → expire old drafts → scan 3 groups → validate (rules) → heat, category →
 *   ladders → venue check → counter-case for the top drafts → store as drafts → re-score live intents.
 * Every dependency is injected so the whole run is testable without a database, Grok or the venues. The job only
 * drafts: it never publishes, on any network. An operator approves drafts in the owner console.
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
import { intentCloseTime } from '@/lib/x-intents-publish';
import { outcomeWindowProblem } from '@/lib/x-intents-window';
import {
  abandoned, claimable, planSteps, recordStep, remainingSteps, settleResearch, spentOf, zeroCost,
  type ResearchCostTally, type ResearchState, type ResearchStatus, type ResearchStep, type StepOutcome,
} from '@/lib/x-intents-research';
import { SCAN_LOOKBACK_HOURS, SCAN_PROMPT_VERSION, type CounterCase, type ScanResult } from '@/lib/x-intents-scan';
import type { IntentRunSummary, LiveIntentHeat } from '@/lib/x-intents-store';
import { MAINNET_LIMITS } from '@/lib/mainnet-launch';
import { matchScore, MIN_OVERLAP } from '@/lib/x-intents-venue';
import {
  INTENT_GROUPS, type ActivityState, type HeatPoint, type IntentEvidence, type HeatScore, type IntentCitation, type IntentGroup, type NewIntentDraft, type RawIntentCandidate,
  type VenueMatch, type XIntent,
} from '@/lib/x-intents-types';

/** The 3 scans each run makes, counted against the daily cap before the run starts. */
export const SCAN_CALLS = INTENT_GROUPS.length;
/** A ladder is created in one transaction, so on mainnet it is never longer than what fits in one. */
export const maxLadderSteps = (network: 'testnet' | 'mainnet') => (network === 'mainnet' ? MAINNET_LIMITS.marketsPerAction : 3);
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
  /**
   * X_INTENTS_MAX_COST_PER_RUN_USD, for a scan and its enrich passes together (one cycle). The enrich pass may hold only what
   * the cycle has not spent yet. Null: no cycle limit.
   */
  cycleCapUsd?: number | null;
  /** X_INTENTS_MAX_COST_PER_CANDIDATE_USD: the most one draft's research may cost over all passes. Null: no limit. */
  maxPerCandidateUsd?: number | null;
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
  /** Ends a hold whose attempt was never sent (refused for time after the hold was taken): it no longer counts. */
  cancel?(holdId: string): Promise<void>;
  /** Spent and still held in the ledger under this cycle's id (the scan run id): attempts plus open holds. */
  cycleSpend?(runId: string): Promise<number>;
};

export type JobConfig = {
  intervalHours: number; dailyCallCap: number; maxPerRun: number; blockedElectionCountries: string[];
  /** Drafts a run aims for. A run that stores fewer says so; it never spends extra calls to reach it. */
  targetPerRun: number;
  /** X_INTENTS_QUALITY_SCORE=shadow: record the Stage C quality score with each draft. It changes nothing else. */
  qualityShadow?: boolean;
  /** Stage C paid enrichment and the targeted recheck (x-intents-shadow.ts shadowConfig); both off when absent. */
  shadow?: ShadowConfig;
  /** X_INTENTS_RUN_SECONDS (local runs only, 300 to 900): stretches the pass timers, see passTimes. */
  runSeconds?: number;
  /** X_INTENTS_SCAN_ATTEMPTS (1 to 3): HTTP attempts per scan call, retries and the backup key included. */
  scanAttempts?: number;
  /** X_INTENTS_MAX_COUNTER_CASES (0 or more): counter-cases per run, below any budget-mode cap. 0: none, no backfill. */
  maxCounterCases?: number;
};

/**
 * The pass timers. Default: sized for the route's 300 s limit on Vercel. A longer local run (X_INTENTS_RUN_SECONDS)
 * stretches them in proportion, except that a scan stays under 290 s: Node's fetch drops a request whose headers have
 * not arrived after 300 s, and a non-streaming Grok reply sends none until it is done.
 */
export function passTimes(runSeconds?: number): { scanMs: number; counterCaseMs: number; grokDeadlineMs: number; lastCallStartMs: number } {
  const scale = runSeconds && runSeconds > 300 ? runSeconds / 300 : 1;
  const grokDeadlineMs = Math.round(GROK_DEADLINE_MS * scale);
  return {
    scanMs: Math.min(Math.round(SCAN_TIME_BUDGET_MS * scale), 290_000),
    counterCaseMs: Math.round(COUNTER_CASE_TIME_BUDGET_MS * scale),
    grokDeadlineMs, lastCallStartMs: grokDeadlineMs - MIN_CALL_HEADROOM_MS,
  };
}

const positive = (value: string | undefined, fallback: number, { integer = false, max = Infinity } = {}) => {
  const n = Number(value);
  if (value === undefined || value.trim() === '' || !Number.isFinite(n) || n <= 0 || (integer && !Number.isInteger(n))) return fallback;
  return Math.min(n, max);
};

/** X_INTENTS_* settings with defaults (interval 4 h, cap 30 calls/day, 10 counter-cases and a 10-draft target per run). */
export function jobConfig(env: Record<string, string | undefined> = process.env): JobConfig {
  const whole = (value: string | undefined, min: number, max: number): number | null => {
    const raw = value?.trim() ?? '';
    const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
    return n >= min && n <= max ? n : null;
  };
  const runSeconds = env.VERCEL ? null : whole(env.X_INTENTS_RUN_SECONDS, 300, 900);
  const scanAttempts = whole(env.X_INTENTS_SCAN_ATTEMPTS, 1, 3);
  const maxCounterCases = whole(env.X_INTENTS_MAX_COUNTER_CASES, 0, 20);
  return {
    ...(runSeconds !== null ? { runSeconds } : {}),
    ...(scanAttempts !== null ? { scanAttempts } : {}),
    ...(maxCounterCases !== null ? { maxCounterCases } : {}),
    intervalHours: positive(env.X_INTENTS_INTERVAL_HOURS, 4, { max: 24 }),
    dailyCallCap: positive(env.X_INTENTS_DAILY_CALL_CAP, 30, { integer: true, max: 500 }),
    maxPerRun: positive(env.X_INTENTS_MAX_PER_RUN, 10, { integer: true, max: 20 }),
    targetPerRun: positive(env.X_INTENTS_TARGET_PER_RUN, 10, { integer: true, max: 40 }),
    qualityShadow: env.X_INTENTS_QUALITY_SCORE?.trim().toLowerCase() === 'shadow',
    blockedElectionCountries: (env.X_INTENTS_BLOCKED_ELECTION_COUNTRIES || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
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
    startRun(chainId: number, minIntervalHours: number): Promise<string | null>;
    /**
     * Takes one slot of the daily call cap on run row `runId`, atomically across passes, before an attempt is sent
     * (independent audit, phase 6). False: the cap is used up (perhaps by another pass) or the row is gone.
     */
    takeGrokSlot(chainId: number, runId: string, dailyCap: number): Promise<boolean>;
    /** Gives a taken slot back when nothing was sent (the hold was refused, or no time was left). */
    giveBackGrokSlot(chainId: number, runId: string): Promise<boolean>;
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
    /** Enrich pass: the scan run with this id, or the newest run row (finishedAt null while it runs). */
    latestRun?(chainId: number, id?: string | null): Promise<{ id: string; startedAt: string; finishedAt: string | null } | null>;
    /** Enrich pass: every row that scan run stored, whatever its status now. */
    scanRunDrafts?(chainId: number, run: { id: string; startedAt: string; finishedAt: string }): Promise<XIntent[]>;
    /** Enrich pass: leases these drafts for research, atomically; returns the rows won (x-intents-research.ts). */
    claimResearch?(chainId: number, ids: string[], claim: { claimId: string; passId: string; scanRunId: string; at: string }): Promise<XIntent[]>;
    /** Enrich pass: writes a draft's research state (and Stage C evidence) only while this claim holds it. */
    saveResearch?(chainId: number, id: string, claimId: string, research: ResearchState, shadow?: ShadowEvidence | null): Promise<boolean>;
    /**
     * Enrich pass on a later UTC day than its scan: creates that day's call-counting row ("day:<chain>:<date>"), so the
     * daily call cap counts the calls on the day they are made. Without it such research stays deferred.
     */
    openDayRow?(chainId: number, day: string): Promise<boolean>;
    /** Enrich pass: scan runs started since `since`, newest first, so an older scan's unfinished research is found. */
    recentRuns?(chainId: number, since: string): Promise<{ id: string; startedAt: string; finishedAt: string | null }[]>;
  };
  /**
   * 'scan' (default): discover and store drafts. 'enrich': no scan and no new run row; the counter-cases and Stage C work
   * for the last scan's drafts, with a time budget of its own (X_INTENTS_ENRICH_PASS).
   */
  pass?: 'scan' | 'enrich';
  /** Enrich pass: the scan run to research (`?run=`); the newest scan run when absent. */
  scanRunId?: string | null;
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
    /** What billed attempts cost beyond their estimate (estimates are not provider caps); taken off the allowance. */
    overrunUsd?: number;
    /** Enrich pass: what this scan's cycle had spent or held before the pass, and the cycle limit. */
    cycle?: { spentUsd: number; capUsd: number | null };
    notes: string[];
  };
  /**
   * Every attempt by what became of it (independent audit, phase 6). `planned`: calls asked for. Refused ones sent
   * nothing and took no call slot (a slot taken for a refused hold is given back). `completed`, `failed` and `unknown`
   * are dispatched attempts by their usage record (unknown: no bill and no clear failure, so its estimate stays counted).
   */
  attempts?: {
    planned: number; dispatched: number; refusedCap: number; refusedBudget: number; refusedTime: number; gaveBack: number;
    completed: number; failed: number; unknown: number;
  };
  /** Scan pass: drafts stored for the enrich pass to research (its scan run id). */
  enrichPending?: { scanRunId: string; drafts: number };
  /** Enrich pass: which drafts were claimed and how each one's research ended. */
  research?: {
    scanRunId: string; passId: string; eligible: number; claimed: number; lostClaims: number;
    /** Not claimed: nothing affordable within the candidate's or the pass's allowance, or no time. */
    notClaimed: { id: string; reason: string }[];
    states: Partial<Record<ResearchStatus, number>>;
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
 * deadlines become one ladder of at most `maxSteps`, ordered by level or date. Steps past that are returned as
 * overflow. Order of `items` follows the input, except that ladder steps sit together in step order.
 */
export function assignLadders(candidates: RawIntentCandidate[], newId: () => string = randomUUID, maxSteps: number = maxLadderSteps('testnet')): { items: LadderItem[]; overflow: RawIntentCandidate[] } {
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
    sorted.slice(0, maxSteps).forEach((m, i) => items.push({ candidate: m, ladderId: id, ladderStep: i + 1 }));
    overflow.push(...sorted.slice(maxSteps));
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

/** A draft can be approved for 12 hours after it is stored (decideIntent, expireOldDrafts): research after that is wasted. */
export const DRAFT_REVIEW_MS = 12 * 3_600_000;

/**
 * Runs one pass. An enrich pass with no run id given looks at every scan run of the last 12 hours, newest first, and
 * researches the first one with work it can take: a newer scan whose drafts are done never hides an older scan's
 * unfinished research (deferred for time or budget, or across UTC midnight).
 */
export async function runXIntents(deps: XIntentsJobDeps): Promise<XIntentsRunResult> {
  if (deps.pass !== 'enrich' || deps.scanRunId || !deps.store.recentRuns || !deps.config.shadow?.enrichPass) return runOnePass(deps);
  const since = new Date(deps.now().getTime() - DRAFT_REVIEW_MS).toISOString();
  const runs = await deps.store.recentRuns(deps.chainId, since).catch(() => null);
  if (!runs || runs.length < 2) return runOnePass(deps);
  let first: XIntentsRunResult | null = null;
  for (const run of runs) {
    const out = await runOnePass({ ...deps, scanRunId: run.id });
    first ??= out;
    // Move on to an older run only when this one has nothing to research or has not finished (a scan in progress).
    const next = out.skipped && (/^nothing to research/.test(out.skipped) || /has not finished/.test(out.skipped));
    if (!next) return out;
  }
  return first as XIntentsRunResult;
}

async function runOnePass(deps: XIntentsJobDeps): Promise<XIntentsRunResult> {
  const { chainId, network, config, store } = deps;
  const now = deps.now();
  const result: XIntentsRunResult = {
    chainId, network, runId: null, groups: emptyGroups(), drafted: 0, stored: 0, rejected: [], errors: [],
    grokCalls: 0, counterCases: 0, backfilled: 0, skippedForTime: 0, callsToday: 0, expired: 0, rescored: 0, unseen: 0, verifyFailed: 0,
  };
  const started = now.getTime();
  const times = passTimes(config.runSeconds);
  const timeBudget = deps.timeBudgetMs ?? times.counterCaseMs;

  // Stage A writes the columns of migration 016: without them the run would fail at the insert, so it does not start.
  if (!(await store.xIntentsSchemaReady())) {
    return { ...result, skipped: 'Database migration 016 (x_intents evidence) is not applied yet' };
  }
  const enrichPass = deps.pass === 'enrich';
  type EnrichStore = Required<Pick<XIntentsJobDeps['store'], 'latestRun' | 'scanRunDrafts' | 'claimResearch' | 'saveResearch'>>;
  let enrichStore: EnrichStore | null = null;
  let target: { id: string; startedAt: string; finishedAt: string } | null = null;
  /** The row whose grok_calls count this pass's call slots: the run's own row, or today's day row after UTC midnight. */
  let slotRowId: string | null = null;
  if (enrichPass) {
    // The enrich pass opens no run row (the interval guard would refuse it, or push back the next scan): it works on
    // one scan run's drafts (by its id) and counts its attempts on that scan's row.
    const skip = (reason: string) => ({ ...result, skipped: reason });
    if (!config.shadow?.enrichPass) return skip('X_INTENTS_ENRICH_PASS is not true');
    if (!store.latestRun || !store.scanRunDrafts || !store.claimResearch || !store.saveResearch) return skip('this store has no enrich pass');
    enrichStore = store as EnrichStore;
    const run = await enrichStore.latestRun(chainId, deps.scanRunId ?? null);
    if (!run) return skip(deps.scanRunId ? `scan run ${deps.scanRunId} was not found on this chain` : 'no scan run to enrich');
    if (!run.finishedAt) return skip(`the scan run (${run.id}) has not finished`);
    if (now.getTime() - Date.parse(run.startedAt) > DRAFT_REVIEW_MS) {
      return skip(`the scan run ${run.id} started more than 12 hours ago: its drafts can no longer be approved`);
    }
    // The daily call cap counts calls on the UTC day of the row they are taken on. After midnight the scan's row is a
    // past day's, so the calls go on today's day row instead; money holds keep the scan run id (its cycle).
    const today = now.toISOString().slice(0, 10);
    if (run.startedAt.slice(0, 10) !== today) {
      const opened = store.openDayRow ? await store.openDayRow(chainId, today).catch(() => false) : false;
      if (!opened) {
        return skip(`deferred: scan run ${run.id} started on ${run.startedAt.slice(0, 10)} (UTC) and today is ${today}; this store cannot count its calls on today, so its drafts are not researched`);
      }
      slotRowId = `day:${chainId}:${today}`;
    }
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
  // The enrich pass scans nothing. The daily and monthly budgets bound scan and enrich together; the cycle limit
  // (X_INTENTS_MAX_COST_PER_RUN_USD) bounds a scan and its enrich passes together.
  let groups: IntentGroup[] = enrichPass ? [] : [...INTENT_GROUPS];
  let cycleLeft = Infinity;
  if (plan && enforce) {
    result.budget = {
      enforce, mode: plan.mode, limiting: plan.limiting, allowanceUsd: plan.allowanceUsd, heldUsd: 0, skippedGroups: [], refused: 0, notes: [...plan.notes],
    };
    if (!plan.policy.paidAllowed) {
      return { ...result, skipped: `Budget mode ${plan.mode}: no paid X Intents call this run (${plan.limiting ?? 'no budget is set'})` };
    }
    if (enrichPass && target) {
      // A claim is a lease now: a pass with nothing affordable claims nothing and leaves the drafts for a later pass.
      const spent = deps.budget?.cycleSpend ? await deps.budget.cycleSpend(target.id).catch(() => null) : 0;
      if (spent === null) return { ...result, skipped: 'Budget: what this scan cycle has spent could not be read' };
      const cap = plan.cycleCapUsd ?? null;
      result.budget.cycle = { spentUsd: Math.round(spent * 1e6) / 1e6, capUsd: cap };
      if (cap !== null) cycleLeft = Math.max(0, cap - spent);
    } else {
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
  const runId = target ? target.id : await store.startRun(chainId, config.intervalHours);
  if (!runId) return { ...result, skipped: 'another run started first' };
  result.runId = runId;
  const slotRow = slotRowId ?? runId;

  // Every HTTP attempt (retries and the backup key included) passes the gate: enough time left, a daily-cap slot taken
  // atomically in the store and, when enforcing, a spending hold of the call's estimate. A refused attempt sends nothing
  // and keeps no slot. Off: usage is only recorded.
  let allowanceLeft = Math.min(enforce && plan?.allowanceUsd != null ? plan.allowanceUsd : Infinity, cycleLeft);
  let budgetStop = false;
  // In-process view of the cap; the store's slot is the authority (another pass may take slots at the same time).
  let capLeft = Math.max(0, config.dailyCallCap - callsBefore);
  const attempts = { planned: 0, dispatched: 0, refusedCap: 0, refusedBudget: 0, refusedTime: 0, gaveBack: 0, completed: 0, failed: 0, unknown: 0 };
  result.attempts = attempts;
  const unhold = async (holdId: string | null) => {
    if (holdId && deps.budget) await deps.budget.release(holdId).catch((error) => { result.errors.push(`budget release failed: ${message(error)}`); });
  };
  const usage = (feature: XIntentsFeature, holdId: string | null, estimateUsd: number) =>
    deps.budget?.reporter(feature, { runId, holdId, estimateUsd });
  type Call = { control: GrokCallControl; attempts: number; refused: 'cap' | 'budget' | 'time' | null; holdsSlot: boolean };
  // Counter-case calls planned but not granted yet: Stage C shadow calls (low priority) leave them their cap slots and
  // their share of the allowance, so turning the shadow on never costs a draft its counter-case.
  let counterPending = 0;
  /** Takes a call slot in the store; an attempt whose slot cannot be taken (or recorded) is not sent. */
  const takeSlot = async (): Promise<boolean> => {
    try {
      if (await store.takeGrokSlot(chainId, slotRow, config.dailyCallCap)) return true;
      capLeft = 0;
      return false;
    } catch (error) {
      result.errors.push(`could not take a Grok call slot: ${message(error)}`);
      return false;
    }
  };
  const giveBack = async () => {
    attempts.gaveBack += 1;
    await store.giveBackGrokSlot(chainId, slotRow).catch((error) => { result.errors.push(`could not give back a Grok call slot: ${message(error)}`); });
  };
  const releaseSlot = (c: Call) => {
    if (!c.holdsSlot) return;
    c.holdsSlot = false;
    counterPending = Math.max(0, counterPending - 1);
  };
  /** Per-candidate spend this cycle (prior passes' research cost plus this pass), for X_INTENTS_MAX_COST_PER_CANDIDATE_USD. */
  const candidateSpent = new Map<string, number>();
  const perCandidateCap = enforce ? plan?.maxPerCandidateUsd ?? null : null;
  type CallOptions = { maxAttempts?: number; lowPriority?: boolean; reservedSlot?: boolean; sink?: ResearchCost; candidate?: string; sentFor?: readonly string[] };
  /** Drafts (by key) for which this pass sent at least one request: only those passes count toward a draft's attempts. */
  const sentKeys = new Set<string>();
  const markSent = (opts: CallOptions) => { for (const k of opts.sentFor ?? (opts.candidate ? [opts.candidate] : [])) sentKeys.add(k); };
  /** One Grok call's control: its deadline and its per-attempt gate. `attempts` and `refused` say what happened. */
  const call = (feature: XIntentsFeature, estimate: number, deadlineMs: number, opts: CallOptions = {}): Call => {
    const remaining = deadlineMs - (deps.now().getTime() - started);
    const c: Call = { attempts: 0, refused: null, control: {}, holdsSlot: Boolean(opts.reservedSlot) };
    attempts.planned += 1;
    // An attempt needs MIN_CALL_HEADROOM_MS before its call's deadline, checked before every attempt and again after
    // the hold (an async wait): one cut off by the deadline may still be billed.
    const tooLate = () => deps.now().getTime() - started + MIN_CALL_HEADROOM_MS > deadlineMs;
    // Every attempt's cost (billed, estimated or unknown) is added to the sink and the attempt tally; a bill over the
    // estimate is taken off what the pass may still hold.
    const tracked = (inner: XaiUsageReporter | undefined): XaiUsageReporter => async (event) => {
      const cost = attemptCost(event, estimate);
      if (cost.status === 'settled') attempts.completed += 1;
      else if (cost.status === 'failed') attempts.failed += 1;
      else attempts.unknown += 1;
      if (cost.source === 'billed' && cost.usd > estimate) {
        const over = cost.usd - estimate;
        if (Number.isFinite(allowanceLeft)) allowanceLeft -= over;
        if (opts.candidate) candidateSpent.set(opts.candidate, (candidateSpent.get(opts.candidate) ?? 0) + over);
        if (result.budget) result.budget.overrunUsd = Math.round(((result.budget.overrunUsd ?? 0) + over) * 1e6) / 1e6;
      }
      const sink = opts.sink;
      if (sink) {
        sink.attempts += 1;
        if (cost.source === 'billed') sink.billedUsd += cost.usd;
        else if (cost.status === 'unreconciled') {
          sink.unknownAttempts += 1;
          sink.reservedUsd = (sink.reservedUsd ?? 0) + cost.usd;
        } else if (cost.source === 'estimated') sink.estimatedUsd += cost.usd;
        else if (cost.source === 'unknown') sink.unknownAttempts += 1;
      }
      await inner?.(event);
    };
    const refuse = (why: 'cap' | 'budget' | 'time', reason: string) => {
      c.refused = why;
      if (why === 'cap') attempts.refusedCap += 1;
      else if (why === 'budget') attempts.refusedBudget += 1;
      else attempts.refusedTime += 1;
      return { ok: false as const, reason };
    };
    const gate: AttemptGate = async () => {
      if (opts.maxAttempts && c.attempts >= opts.maxAttempts) return refuse('cap', `only ${opts.maxAttempts} attempt(s) per call (X_INTENTS_SCAN_ATTEMPTS)`);
      if (tooLate()) return refuse('time', `less than ${MIN_CALL_HEADROOM_MS / 1000} s left before this call's deadline`);
      const keep = opts.lowPriority ? counterPending : 0;
      if (capLeft - keep <= 0) {
        return refuse('cap', opts.lowPriority && capLeft > 0
          ? 'the Grok calls left today are kept for counter-cases' : `the daily Grok call cap (${config.dailyCallCap}) is used up`);
      }
      const keepUsd = opts.lowPriority ? counterPending * counterEstimate : 0;
      if (deps.budget && enforce) {
        if (budgetStop || estimate > allowanceLeft - keepUsd + 1e-9) return refuse('budget', `budget: $${estimate.toFixed(2)} does not fit this run's allowance`);
        if (opts.candidate && perCandidateCap !== null && (candidateSpent.get(opts.candidate) ?? 0) + estimate > perCandidateCap + 1e-9) {
          return refuse('budget', `budget: $${estimate.toFixed(2)} would pass the $${perCandidateCap.toFixed(2)} per-candidate cap`);
        }
      }
      // Everything this attempt may use is taken here, synchronously, right after the checks and before the first
      // await: two attempts in flight at once (parallel steps, a retry beside another step) can no longer both pass the
      // same check. Each refusal below gives back what it took. The store's slot and hold stay the authority across
      // processes.
      const enforcing = Boolean(deps.budget && enforce);
      capLeft -= 1;
      if (enforcing) {
        allowanceLeft -= estimate;
        if (opts.candidate) candidateSpent.set(opts.candidate, (candidateSpent.get(opts.candidate) ?? 0) + estimate);
      }
      const giveMoneyBack = () => {
        if (!enforcing) return;
        allowanceLeft += estimate;
        if (opts.candidate) candidateSpent.set(opts.candidate, (candidateSpent.get(opts.candidate) ?? 0) - estimate);
      };
      // The slot is taken before the hold: a hold released with no attempt recorded would stay counted as unreconciled.
      if (!(await takeSlot())) {
        giveMoneyBack();
        return refuse('cap', `the daily Grok call cap (${config.dailyCallCap}) is used up, or the attempt could not be counted`);
      }
      if (!deps.budget || !enforce) {
        // Record-only (the default while X_INTENTS_BUDGET_ENFORCE is off): the slot is taken under a lock that can wait.
        if (tooLate()) {
          capLeft += 1;
          await giveBack();
          return refuse('time', 'no time left once the call slot was taken');
        }
        c.attempts += 1;
        attempts.dispatched += 1;
        result.grokCalls += 1;
        markSent(opts);
        releaseSlot(c);
        return { ok: true, onUsage: tracked(usage(feature, null, estimate)) };
      }
      const undo = async () => {
        capLeft += 1;
        giveMoneyBack();
        await giveBack();
      };
      const holdId = await deps.budget.reserve(feature, estimate, runId).catch((error) => {
        result.errors.push(`budget hold failed: ${message(error)}`);
        return null;
      });
      if (!holdId) {
        await undo();
        return refuse('budget', `budget: a $${estimate.toFixed(2)} hold would pass a limit`);
      }
      if (tooLate()) {
        // Nothing was sent: the hold ends uncounted (or, without cancel, stays counted as unreconciled: conservative).
        if (deps.budget.cancel) await deps.budget.cancel(holdId).catch((error) => { result.errors.push(`budget cancel failed: ${message(error)}`); });
        else await unhold(holdId);
        await undo();
        return refuse('time', 'no time left once the hold was taken');
      }
      if (result.budget) result.budget.heldUsd = Math.round((result.budget.heldUsd + estimate) * 1e6) / 1e6;
      c.attempts += 1;
      attempts.dispatched += 1;
      result.grokCalls += 1;
      markSent(opts);
      releaseSlot(c);
      return { ok: true, onUsage: tracked(usage(feature, holdId, estimate)), settle: () => unhold(holdId) };
    };
    c.control = { signal: AbortSignal.timeout(Math.max(1, remaining)), onUsage: tracked(usage(feature, null, estimate)), beforeAttempt: gate };
    return c;
  };
  /** A call refused before any attempt made no request: a budget, cap or time refusal, not a provider failure. */
  const refusedOutright = (c: Call) => c.attempts === 0 && c.refused !== null;
  const scanEstimate = plan?.scanEstimateUsd ?? 0;
  const counterEstimate = plan?.counterEstimateUsd ?? 0;
  const estimateOf = (feature: XIntentsFeature) => plan?.estimates?.[feature] ?? 0;
  /** No call starts without MIN_CALL_HEADROOM_MS left before GROK_DEADLINE_MS: a call cut off there may still be billed. */
  const outOfTime = () => deps.now().getTime() - started >= Math.min(timeBudget, times.lastCallStartMs);

  // Stage C paid work (spec phase 20, stage 2), off by default. Enforcing, it runs only in normal mode. A counter-case
  // that does not fit the per-candidate cap no longer stops it (independent audit, phase 5): each step is planned on
  // its own, the most useful first. Record-only runs are unaffected.
  const shadowAllowed = !enforce || plan?.mode === 'normal';
  const shadowWanted = Boolean((config.shadow?.enrich && config.qualityShadow) || config.shadow?.recheck) && Boolean(deps.shadow);
  if (shadowWanted && !shadowAllowed && result.budget) result.budget.notes.push(`Stage C shadow work skipped: budget mode ${plan?.mode}`);
  // X_INTENTS_ENRICH_PASS: the scan leaves the enrichment to the enrich pass, which has a time budget of its own.
  const deferred = !enrichPass && Boolean(config.shadow?.enrichPass) && Boolean(config.shadow?.enrich && config.qualityShadow && deps.shadow);
  if (deferred) {
    result.shadowDeferred = true;
    result.budget?.notes.push('Stage C shadow work left to the enrich pass (X_INTENTS_ENRICH_PASS)');
  }
  const shadowOn = shadowAllowed && !deferred && Boolean(config.shadow?.enrich && config.qualityShadow && deps.shadow);
  const recheckOn = shadowAllowed && !enrichPass && Boolean(config.shadow?.recheck && deps.shadow);
  const policyCap = enforce ? plan?.policy.maxCounterCases ?? null : null;
  const configCap = config.maxCounterCases ?? null;
  const modeCap = policyCap === null ? configCap : configCap === null ? policyCap : Math.min(policyCap, configCap);
  const counterOn = modeCap === null || modeCap > 0;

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
    /** Enrich pass: each claimed draft's research lease, the steps it wants and the steps this pass may run. */
    type Work = {
      id: string; research: ResearchState; wanted: ResearchStep[]; run: Set<ResearchStep>; deferred: { step: ResearchStep; reason: string }[];
      /** Place in the ranking of every row the scan stored (the stored order), 0-based. */
      fullRank: number; priorCost: ResearchCostTally;
    };
    const workOf = new Map<Draft, Work>();
    const claimId = randomUUID();
    if (enrichStore && target) {
      const rows = await enrichStore.scanRunDrafts(chainId, target);
      const all: Draft[] = [];
      const rowOf = new Map<Draft, XIntent>();
      for (const x of rows) {
        const d = draftFromStored(x);
        if (!d || !x.evidence) {
          if (x.status === 'draft') result.errors.push(`enrich: draft ${x.id} has no discovery evidence`);
          continue;
        }
        all.push(d);
        rowOf.set(d, x);
        // Older rows kept no grounded ids: their scan citations stay untimed (momentum reads the baseline alone).
        const ids = apiPostIds.get(x.group) ?? new Set<string>();
        for (const id of x.evidence.groundedPostIds ?? []) ids.add(id);
        apiPostIds.set(x.group, ids);
      }
      const allRanked = rankDrafts(all);
      // Scored again now, as the scan scored them; the scan's equivalence check is reused, not repeated.
      const allQualities = allRanked.map((d) => (config.qualityShadow ? scoreQuality({
        candidate: d.candidate, heat: d.heat, venue: d.venue, venueSearchComplete: d.venueComplete, now,
        equivalence: rowOf.get(d)?.evidence?.quality?.equivalence ?? null,
        momentum: momentumOf(windowCounts(d.candidate.citations, now, apiPostIds.get(d.candidate.group))),
      }) : undefined));
      // The shortlist is drawn from every row the scan stored, whatever its status now, so it stays the same when the
      // operator decides one and a later pass never researches the next draft in its place.
      const n = config.shadow?.shortlist ?? 3;
      const shortlisted = new Set(shadowOn
        ? shortlistOf(allRanked.map((d, i) => ({ d, i, quality: allQualities[i] as QualityResult })), n).map((p) => p.d) : []);
      const inGroup = (g: IntentGroup) => [...shortlisted].filter((d) => d.candidate.group === g).length;
      const stepFeature: Record<Exclude<ResearchStep, 'counter_case'>, XIntentsFeature> = {
        baseline: 'x-intents.baseline', debate: 'x-intents.debate', source_check: 'x-intents.source-check', review: 'x-intents.review',
      };
      let passLeft = enforce ? allowanceLeft : Infinity;
      const chosen: { d: Draft; x: XIntent; wanted: ResearchStep[]; run: ResearchStep[]; deferred: { step: ResearchStep; reason: string }[]; prior: ResearchState | null }[] = [];
      const notClaimed: { id: string; reason: string }[] = [];
      let eligible = 0;
      for (const d of allRanked) {
        const x = rowOf.get(d) as XIntent;
        if (x.status !== 'draft') continue;
        // Past its review window the draft can no longer be approved (it is expired by the next scan): never research it.
        if (now.getTime() - Date.parse(x.createdAt) > DRAFT_REVIEW_MS) continue;
        const prior = x.evidence?.research ?? null;
        // Stage C evidence written by a scan pass (or the one-time claim before leases): its steps are done.
        const shadowDone = !prior && Boolean(x.evidence?.shadow);
        const wanted: ResearchStep[] = [];
        if (counterOn && !x.counterCase) wanted.push('counter_case');
        if (shortlisted.has(d) && !shadowDone) wanted.push('baseline', 'debate', ...(d.candidate.kind === 'price' ? [] : ['source_check' as const]), 'review');
        const left = remainingSteps(prior, wanted);
        if (!left.length) continue;
        // A market that can no longer be published (its close is now too near or past) is not worth researching.
        const close = intentCloseTime(x);
        const windowIssue = outcomeWindowProblem(close === null ? Number.NaN : close * 1000, now.getTime());
        if (windowIssue) {
          notClaimed.push({ id: x.id, reason: `outside the outcome window: ${windowIssue}` });
          continue;
        }
        eligible += 1;
        if (abandoned(prior, now)) {
          notClaimed.push({ id: x.id, reason: `abandoned: ${prior?.claims} leases expired without the research being saved; left for the operator` });
          continue;
        }
        if (!claimable(prior, now)) {
          notClaimed.push({ id: x.id, reason: `research is ${prior?.state}${prior?.nextEligibleAt ? ` until ${prior.nextEligibleAt}` : ''}${prior?.claimExpiresAt ? ` (lease to ${prior.claimExpiresAt})` : ''}` });
          continue;
        }
        const est = (step: ResearchStep) => (!enforce ? 0 : step === 'counter_case' ? counterEstimate
          : step === 'baseline' ? estimateOf('x-intents.baseline') / Math.max(1, inGroup(d.candidate.group)) : estimateOf(stepFeature[step]));
        const spent = spentOf(prior?.cost ?? zeroCost());
        const candidateLeft = perCandidateCap === null ? Infinity : perCandidateCap - spent;
        const planned = planSteps(left.map((step) => ({ step, estimateUsd: est(step) })), Math.min(candidateLeft, passLeft));
        if (!planned.run.length) {
          notClaimed.push({ id: x.id, reason: planned.deferred[0]?.reason ?? 'nothing affordable' });
          continue;
        }
        passLeft -= planned.run.reduce((sum, step) => sum + est(step), 0);
        chosen.push({ d, x, wanted, run: planned.run, deferred: planned.deferred, prior });
      }
      // No claim without time to use it: a claimed draft not worked on would wait for its lease to expire.
      const claimed = chosen.length && !outOfTime()
        ? await enrichStore.claimResearch(chainId, chosen.map((c) => c.x.id), { claimId, passId: claimId, scanRunId: target.id, at: now.toISOString() })
        : [];
      if (chosen.length && outOfTime()) for (const c of chosen) notClaimed.push({ id: c.x.id, reason: 'no time left in this pass' });
      const won = new Map(claimed.map((w) => [w.id, w]));
      for (const c of chosen) {
        const w = won.get(c.x.id);
        const research = w?.evidence?.research;
        if (!research) continue;
        storedIdOf.set(c.d, c.x.id);
        candidateSpent.set(c.x.id, spentOf(c.prior?.cost ?? zeroCost()));
        workOf.set(c.d, {
          id: c.x.id, research, wanted: c.wanted, run: new Set(c.run), deferred: c.deferred, fullRank: allRanked.indexOf(c.d), priorCost: c.prior?.cost ?? zeroCost(),
        });
      }
      result.research = { scanRunId: target.id, passId: claimId, eligible, claimed: workOf.size, lostClaims: chosen.length - workOf.size, notClaimed, states: {} };
      ranked = allRanked.filter((d) => workOf.has(d));
      qualities = ranked.map((d) => allQualities[allRanked.indexOf(d)]);
      if (!ranked.length) {
        return { ...result, skipped: eligible
          ? `nothing claimed: ${eligible} draft(s) of scan run ${target.id} still need research, none could be taken now${chosen.length > workOf.size ? ' (another pass holds them)' : ''}`
          : `nothing to research: scan run ${target.id}'s drafts are done, decided or have no evidence` };
      }
    } else {
      // 1. Scan the groups at once (each call takes about two minutes). A group whose hold is refused is not scanned.
      const budgetSkipped = new Set<IntentGroup>();
      const scanOne = async (group: IntentGroup): Promise<ScanResult | null> => {
        const c = call('x-intents.scan', scanEstimate, times.scanMs, { maxAttempts: config.scanAttempts });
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
      const maxSteps = maxLadderSteps(deps.network);
      const { items, overflow } = assignLadders(valid.map((v) => v.candidate), deps.newId ?? randomUUID, maxSteps);
      for (const c of overflow) result.rejected.push({ group: c.group, question: c.question, reasons: [`ladder has more than ${maxSteps} steps`] });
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
    let perRunLeft = modeCap === null ? config.maxPerRun : Math.min(config.maxPerRun, modeCap);
    // Every scan attempt (retries included) already took its slot of the day's cap in the gate.
    const takeCall = (): 'ok' | 'calls' | 'time' => {
      if (perRunLeft <= 0 || capLeft <= 0 || budgetStop) return 'calls';
      if (outOfTime()) return 'time';
      perRunLeft -= 1;
      return 'ok';
    };
    /** The per-candidate key: the stored row id on the enrich pass, the question on a scan. */
    const keyOf = (d: Draft) => storedIdOf.get(d) ?? d.candidate.question;
    /** What became of each draft's counter-case this pass, for its research state. */
    const counterStatus = new Map<Draft, StepOutcome['status']>();
    /** Cost of each draft's paid work this pass (counter-case and Stage C, the baseline share included). */
    const passCost = new Map<Draft, ResearchCost>();
    const costOf = (d: Draft) => {
      let c = passCost.get(d);
      if (!c) passCost.set(d, (c = noCost()));
      return c;
    };
    const addInto = (to: ResearchCost, from: ResearchCost, share = 1) => {
      to.attempts += from.attempts / share;
      to.billedUsd += from.billedUsd / share;
      to.estimatedUsd += from.estimatedUsd / share;
      to.unknownAttempts += from.unknownAttempts / share;
      to.reservedUsd = (to.reservedUsd ?? 0) + (from.reservedUsd ?? 0) / share;
    };
    const tallyOf = (c: ResearchCost): ResearchCostTally => ({
      attempts: c.attempts, billedUsd: c.billedUsd, estimatedUsd: c.estimatedUsd, reservedUsd: c.reservedUsd ?? 0, unknownAttempts: c.unknownAttempts,
    });
    const cumulative = (d: Draft): ResearchCostTally => {
      const w = workOf.get(d);
      const now_ = tallyOf(costOf(d));
      const p = w?.priorCost ?? zeroCost();
      return {
        attempts: p.attempts + now_.attempts, billedUsd: p.billedUsd + now_.billedUsd, estimatedUsd: p.estimatedUsd + now_.estimatedUsd,
        reservedUsd: p.reservedUsd + now_.reservedUsd, unknownAttempts: p.unknownAttempts + now_.unknownAttempts,
      };
    };
    /**
     * Enrich pass: a finished paid step is saved at once, the lease kept, so a pass that dies later never pays for it
     * again. A save the claim no longer allows (the lease was taken over, or the draft decided) is reported.
     */
    const checkpoint = async (d: Draft, step: ResearchStep, value: unknown) => {
      const w = workOf.get(d);
      if (!w || !enrichStore) return;
      w.research = recordStep(w.research, step, value, cumulative(d), deps.now());
      try {
        if (!(await enrichStore.saveResearch(chainId, w.id, claimId, w.research))) result.errors.push(`enrich: ${step} not saved for ${w.id}: the claim was lost or the draft decided`);
      } catch (error) {
        result.errors.push(`enrich: ${step} not saved for ${w.id}: ${message(error)}`);
      }
    };
    /** `reserved`: one of this run's planned counter-cases, whose cap slot and allowance shadow work must leave alone. */
    const counterCase = async (candidate: RawIntentCandidate, reserved = false, d?: Draft): Promise<CounterCase | null> => {
      const take = takeCall();
      if (take === 'time') result.skippedForTime += 1;
      if (take !== 'ok') {
        if (reserved) counterPending = Math.max(0, counterPending - 1);
        if (d) counterStatus.set(d, take === 'time' ? 'deferred_time' : 'deferred_budget');
        return null;
      }
      const sink = d ? noCost() : undefined;
      const c = call('x-intents.counter-case', counterEstimate, times.grokDeadlineMs, { reservedSlot: reserved, sink, candidate: d ? keyOf(d) : undefined });
      try {
        const out = await deps.writeCounterCase(candidate, c.control);
        if (d) counterStatus.set(d, refusedOutright(c) ? (c.refused === 'time' ? 'deferred_time' : 'deferred_budget') : out ? 'done' : 'failed');
        return out;
      } catch (error) {
        result.errors.push(`counter-case failed for "${short(candidate.topic)}": ${message(error)}`);
        if (d) counterStatus.set(d, refusedOutright(c) ? (c.refused === 'time' ? 'deferred_time' : 'deferred_budget') : 'failed');
        return null;
      } finally {
        if (d && sink) addInto(costOf(d), sink);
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
    // Enrich pass: only the claimed drafts this pass may argue (a draft with a counter-case is not argued again).
    const firstBatch = ranked.filter((d) => !d.counter && (!enrichPass || Boolean(workOf.get(d)?.run.has('counter_case')))).slice(0, Math.max(0, perRunLeft));
    counterPending = firstBatch.length;

    // Stage C paid work: every call is low priority in the gate, starts only inside the time budget, and never throws
    // into the run: a refusal, a failure or no time is recorded as such.
    const refusal = (c: Call) => (c.refused === 'cap'
      ? 'no Grok call left for shadow work (the daily cap, or calls kept for counter-cases)'
      : 'the budget did not allow it');
    type Paid<T> = { status: 'done'; value: T } | { status: 'failed'; error: string } | { status: 'refused'; reason: string } | { status: 'skipped_for_time' };
    const paid = async <T>(feature: XIntentsFeature, sink: ResearchCost, fn: (control: GrokCallControl) => Promise<T>, candidate?: string, sentFor?: string[]): Promise<Paid<T>> => {
      if (outOfTime()) return { status: 'skipped_for_time' };
      const c = call(feature, estimateOf(feature), times.grokDeadlineMs, { lowPriority: true, sink, candidate, sentFor });
      const refused = (): Paid<T> => (c.refused === 'time' ? { status: 'skipped_for_time' } : { status: 'refused', reason: refusal(c) });
      let value: T;
      try {
        value = await fn(c.control);
      } catch (error) {
        return refusedOutright(c) ? refused() : { status: 'failed', error: message(error) };
      }
      // A module that catches its own errors still made no request when the gate refused the first attempt.
      return refusedOutright(c) ? refused() : { status: 'done', value };
    };
    /** Each shortlisted draft's Stage C step results this pass, for its research state. */
    const stepStatus = new Map<Draft, Partial<Record<ResearchStep, { status: string; reason?: string; error?: string }>>>();
    const noteStep = (d: Draft, step: ResearchStep, r: { status: string; reason?: string; error?: string }) => {
      stepStatus.set(d, { ...(stepStatus.get(d) ?? {}), [step]: r });
    };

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
      /** A step this draft already finished in an earlier pass (reused, never paid again), or why it waits this pass. */
      const priorOf = (d: Draft, step: ResearchStep): { reuse: unknown } | { wait: string } | null => {
        const w = workOf.get(d);
        if (!w) return null;
        if (w.research.results[step] !== undefined || w.research.completedSteps.includes(step)) {
          return { reuse: w.research.results[step] ?? { status: 'not_applicable', reason: 'done in an earlier pass' } };
        }
        if (!w.run.has(step)) return { wait: w.deferred.find((x) => x.step === step)?.reason ?? 'left for a later pass' };
        return null;
      };
      /** Runs one paid step for a draft (or reuses it), keeping its cost apart, and saves it when it is done. */
      const step = async <T, S extends { status: string }>(d: Draft, s: ResearchStep, feature: XIntentsFeature, fn: (control: GrokCallControl) => Promise<T>,
        map: (r: Paid<T>) => S, sink: ResearchCost): Promise<S> => {
        const prior = priorOf(d, s);
        if (prior && 'reuse' in prior && prior.reuse !== undefined) return prior.reuse as S;
        if (prior && 'wait' in prior) {
          const r = { status: 'refused', reason: prior.wait } as unknown as S;
          noteStep(d, s, { status: 'deferred_budget', reason: prior.wait });
          return r;
        }
        const stepSink = noCost();
        const mapped = map(await paid(feature, stepSink, fn, keyOf(d)));
        addInto(sink, stepSink);
        addInto(t.cost, stepSink);
        tally(mapped);
        const m = mapped as unknown as { status: string; reason?: string; error?: string };
        noteStep(d, s, m);
        if (mapped.status === 'done' || mapped.status === 'not_applicable') await checkpoint(d, s, mapped);
        return mapped;
      };
      try {
        // Shortlist by the discovery-only score (activity estimates, duplicate checks, settlement terms). The enrich
        // pass researches the drafts it claimed for Stage C (its shortlist was drawn from every row of the scan run).
        const picked = enrichPass
          ? ranked.map((d, i) => ({ d, i, quality: qualities[i] as QualityResult })).filter((p) => workOf.get(p.d)?.wanted.includes('debate'))
          : shortlistOf(ranked.map((d, i) => ({ d, i, quality: qualities[i] as QualityResult })), n);
        t.current = ranked.slice(0, n).map((d, i) => entry(d, qualities[i], null));

        // The 7-day baseline: one x-only call per group for its shortlisted topics still without one. Its cost is shared
        // evenly by the drafts it serves.
        const byGroup = new Map<IntentGroup, typeof picked>();
        for (const p of picked) byGroup.set(p.d.candidate.group, [...(byGroup.get(p.d.candidate.group) ?? []), p]);
        type Baseline = { status: ShadowEvidence['momentum']['baseline']; posts: { url: string }[] };
        const baselineOf = new Map<Draft, Baseline>();
        const baselineWork = Promise.all([...byGroup].map(async ([, items]) => {
          const need: typeof items = [];
          for (const p of items) {
            const prior = priorOf(p.d, 'baseline');
            if (prior && 'reuse' in prior && Array.isArray(prior.reuse)) {
              baselineOf.set(p.d, { status: { status: 'done', value: { posts: prior.reuse.length } }, posts: prior.reuse as { url: string }[] });
            } else if (prior && 'wait' in prior) {
              baselineOf.set(p.d, { status: { status: 'refused', reason: prior.wait }, posts: [] });
              noteStep(p.d, 'baseline', { status: 'deferred_budget', reason: prior.wait });
            } else need.push(p);
          }
          if (!need.length) return;
          const sink = noCost();
          const r = await paid('x-intents.baseline', sink,
            (control) => shadow.sampleBaseline(need.map((p) => ({ topic: p.d.candidate.topic, question: p.d.candidate.question })), control),
            undefined, need.map((p) => keyOf(p.d)));
          const mapped: ShadowStep<Map<number, { url: string }[]>> = r.status === 'done'
            ? (r.value.ok ? { status: 'done', value: r.value.posts } : { status: 'failed', error: r.value.error })
            : r;
          tally(mapped);
          addInto(t.cost, sink);
          for (const [k, p] of need.entries()) {
            addInto(costOf(p.d), sink, need.length);
            const posts = mapped.status === 'done' ? mapped.value.get(k) ?? [] : [];
            const status: Baseline['status'] = mapped.status === 'done' ? { status: 'done', value: { posts: posts.length } } : mapped;
            baselineOf.set(p.d, { status, posts });
            noteStep(p.d, 'baseline', mapped as { status: string });
            if (mapped.status === 'done') await checkpoint(p.d, 'baseline', posts);
          }
        }));

        const enrichOne = async (p: (typeof picked)[number]) => {
          const c = p.d.candidate;
          const sink = costOf(p.d);
          const [debate, sourceCheck] = await Promise.all([
            step(p.d, 'debate', 'x-intents.debate', (control) => shadow.extractDebate(c, control), (r): ShadowEvidence['debate'] => (r.status === 'done'
              ? (r.value.ok
                ? { status: 'done', value: {
                  extraction: r.value.debate, assessment: assessDebate(r.value.debate),
                  authors: sideAuthors(r.value.debate, r.value.apiCitations), outcome: outcomeSupport(r.value.debate),
                } }
                : { status: 'failed', error: r.value.error })
              : r), sink),
            c.kind === 'price'
              ? Promise.resolve({ status: 'not_applicable', reason: 'settled by the price oracle; no source check' } as ShadowEvidence['sourceCheck'])
              : step(p.d, 'source_check', 'x-intents.source-check', (control) => shadow.checkSource(c, control), (r): ShadowEvidence['sourceCheck'] => (r.status === 'done'
                ? (!r.value.ok
                  ? { status: 'failed', error: r.value.error }
                  : r.value.check
                    ? { status: 'done', value: r.value.check }
                    : { status: 'not_applicable', reason: 'skipped' in r.value ? r.value.skipped : 'no source check' })
                : r), sink),
          ]);
          const extraction = debate.status === 'done' ? debate.value.extraction : null;
          const check = sourceCheck.status === 'done' ? sourceCheck.value : null;
          // The independent review reads the debate and the source check when they exist, and says when they do not.
          const review = await step(p.d, 'review', 'x-intents.review', (control) => shadow.reviewDraft(c, {
            now, debate: extraction, venue: p.d.venue, venueSearchComplete: p.d.venueComplete, sourceCheck: check,
          }, control, {
            // A rewrite may keep the draft's own question (a rule-only change): it is not a duplicate of itself.
            now, network, liveQuestions: new Set([...live].filter((q) => q !== c.question.trim().toLowerCase())),
            blockedElectionCountries: config.blockedElectionCountries,
          }), (r): ShadowEvidence['review'] => (r.status === 'done'
            ? (r.value.ok
              ? { status: 'done', value: {
                final: r.value.final,
                reasons: (r.value.second ?? r.value.first).finalReasons,
                // Recorded only: a rewrite never replaces the stored question or rule.
                suggestedRewrite: r.value.first.rewrite,
                rewriteRefused: r.value.rewrite?.refused.length ? r.value.rewrite.refused : null,
              } }
              : { status: 'failed', error: r.value.error })
            : r), sink);
          return { p, debate, sourceCheck, review, extraction, check };
        };
        const [enriched] = await Promise.all([mapLimit(picked, SHADOW_CONCURRENCY, enrichOne), baselineWork]);

        const scored = enriched.map((e) => {
          const c = e.p.d.candidate;
          const b = baselineOf.get(e.p.d);
          const posts = b?.posts ?? [];
          const grounded = new Set([...(apiPostIds.get(c.group) ?? []), ...posts.map((x) => statusIdOf(x.url)).filter((id): id is string => id !== null)]);
          const momentum = momentumOf(windowCounts([...c.citations, ...posts], now, grounded));
          const quality = scoreQuality({
            candidate: c, heat: e.p.d.heat, venue: e.p.d.venue, venueSearchComplete: e.p.d.venueComplete, now,
            equivalence: qualities[e.p.i]?.equivalence ?? null, momentum, debate: e.extraction, sourceCheck: e.check,
          });
          // Everything this draft's research has cost: earlier passes, this pass, and its share of the baseline.
          const total = cumulative(e.p.d);
          const cost: ResearchCost = { attempts: total.attempts, billedUsd: total.billedUsd, estimatedUsd: total.estimatedUsd, unknownAttempts: total.unknownAttempts, reservedUsd: total.reservedUsd };
          const baseline: ShadowEvidence['momentum']['baseline'] = b ? b.status : { status: 'not_applicable', reason: 'no baseline for this group' };
          return {
            e, quality, cost, review: e.review.status === 'done' ? e.review.value.final : null,
            momentum: { source: posts.length ? 'scan citations and the 7-day baseline' : 'scan citations', baseline, value: momentum } as ShadowEvidence['momentum'],
          };
        });
        const ranking = rankShadow(scored);
        ranking.forEach((r, k) => {
          out.set(r.e.p.d, {
            version: SHADOW_VERSION, at: now.toISOString(), currentRank: (workOf.get(r.e.p.d)?.fullRank ?? r.e.p.i) + 1, shadowRank: k + 1,
            debate: r.e.debate, sourceCheck: r.e.sourceCheck, review: r.e.review, momentum: r.momentum, quality: r.quality, cost: r.cost,
          });
        });
        t.shadow = ranking.map((r) => entry(r.e.p.d, r.quality, r.review));
        t.current = t.current.map((x, i) => ({ ...x, review: out.get(ranked[i])?.review.status === 'done'
          ? (out.get(ranked[i])?.review as { value: { final: ShortlistEntry['review'] } }).value.final : null }));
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
        d.counter = await counterCase(d.candidate, true, enrichPass ? d : undefined);
        if (d.counter) {
          result.counterCases += 1;
          newCounters.add(d);
          // Enrich pass: stored at once (only while it is a fresh draft without one), then saved as a finished step.
          const id = storedIdOf.get(d);
          if (enrichStore && id) {
            const counter = d.counter;
            try {
              if (await store.setCounterCase(chainId, id, counter.text, counter.citations)) await checkpoint(d, 'counter_case', undefined);
              else result.errors.push(`enrich: counter-case not stored for ${id}: it is no longer a fresh draft without one`);
            } catch (error) {
              result.errors.push(`enrich: counter-case not stored for ${id}: ${message(error)}`);
            }
          }
        }
      }),
      runShadow(),
      runRechecks(),
    ]);

    // Enrich pass: each claimed draft's research is settled and its lease released, with its Stage C evidence, only
    // while this claim still holds it. Nothing is inserted, backfilled or re-scored, and the scan's run row keeps its
    // own summary.
    if (enrichStore) {
      const states: Partial<Record<ResearchStatus, number>> = {};
      for (const [d, w] of workOf) {
        const outcomes: StepOutcome[] = [];
        for (const s of remainingSteps(w.research, w.wanted)) {
          if (s === 'counter_case') {
            const st = counterStatus.get(d);
            if (st === 'done') outcomes.push({ step: s, status: 'done', value: undefined });
            else if (st === 'failed') outcomes.push({ step: s, status: 'failed', error: 'the counter-case call failed or returned nothing usable' });
            else if (st === 'deferred_time') outcomes.push({ step: s, status: 'deferred_time', reason: 'no time left in this pass' });
            else outcomes.push({ step: s, status: 'deferred_budget', reason: w.deferred.find((x) => x.step === s)?.reason ?? 'no counter-case slot or allowance left this pass' });
            continue;
          }
          const r = stepStatus.get(d)?.[s];
          if (!r) outcomes.push({ step: s, status: w.run.has(s) ? 'deferred_time' : 'deferred_budget', reason: w.deferred.find((x) => x.step === s)?.reason ?? 'not reached this pass' });
          else if (r.status === 'done' || r.status === 'not_applicable') outcomes.push({ step: s, status: 'not_applicable' });
          else if (r.status === 'failed') outcomes.push({ step: s, status: 'failed', error: r.error ?? 'failed' });
          else if (r.status === 'skipped_for_time') outcomes.push({ step: s, status: 'deferred_time', reason: 'no time left in this pass' });
          else outcomes.push({ step: s, status: 'deferred_budget', reason: r.reason ?? 'refused' });
        }
        // The gate granted at least one request for this draft this pass: only such a pass counts toward its attempts.
        const dispatched = sentKeys.has(keyOf(d));
        const settled = settleResearch(w.research, outcomes, w.wanted, cumulative(d), deps.now(), dispatched);
        states[settled.state] = (states[settled.state] ?? 0) + 1;
        try {
          if (!(await enrichStore.saveResearch(chainId, w.id, claimId, settled, shadowOut.get(d) ?? null))) {
            result.errors.push(`enrich: research not saved for ${w.id}: the claim was lost or the draft decided`);
          }
        } catch (error) {
          result.errors.push(`enrich: research not saved for ${w.id}: ${message(error)}`);
        }
      }
      if (result.research) result.research.states = states;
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
    // The enrich pass researches these by this run's id (`?pass=enrich&run=`), or the next scheduled call does it.
    if (deferred && stored.length) result.enrichPending = { scanRunId: runId, drafts: stored.length };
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
