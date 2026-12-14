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
import type { ModePolicy, OperatingMode } from '@/lib/ai-usage';
import { scoreQuality, type QualityBand, type QualityResult } from '@/lib/x-intents-quality';
import type { AttemptGate, XaiUsageReporter } from '@/lib/xai';
import { categoryFor, isCooling, sampleAdequate, scoreHeat, validateCandidate } from '@/lib/x-intents-rules';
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
    recordActivityState(chainId: number, id: string, state: ActivityState, failedAt: string | null): Promise<boolean>;
    /** Migration 016 is applied (Stage A columns exist). */
    xIntentsSchemaReady(): Promise<boolean>;
    draftsMissingCounterCase(chainId: number, limit: number): Promise<XIntent[]>;
    setCounterCase(chainId: number, id: string, text: string, citations: IntentCitation[]): Promise<boolean>;
  };
  scanGroup(group: IntentGroup, control?: GrokCallControl): Promise<ScanResult>;
  checkVenues(candidate: RawIntentCandidate): Promise<{ match: VenueMatch | null; complete: boolean }>;
  writeCounterCase(candidate: RawIntentCandidate, control?: GrokCallControl): Promise<CounterCase | null>;
  newId?: () => string;
  /** Override of COUNTER_CASE_TIME_BUDGET_MS (tests). */
  timeBudgetMs?: number;
  budget?: JobBudget;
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

/** A stored draft in the shape writeCounterCase takes (it reads the question, rule, source, topic and lean). */
function intentAsCandidate(x: XIntent): RawIntentCandidate {
  return {
    group: x.group, topic: x.topic, whyTrending: '', question: x.question, kind: x.kind, deadline: x.deadline,
    deadlineTime: x.deadlineTime, rule: x.rule, ifUnclear: x.ifUnclear, sourceName: x.sourceName, sourceUrl: x.sourceUrl,
    xLean: x.xLean, xLeanState: x.xLeanState,
    heatInputs: { approxPosts: x.approxPosts, uniqueAuthors: 0, sampleSize: 0, top10AuthorShare: null, newAccountShare: null, sustained: false },
    symbol: x.symbol, threshold: x.threshold, watchWord: x.watchWord, citations: x.citations,
  };
}

/** The discovery evidence stored with a draft (plan 1.4). Every number is Grok's estimate (no X API). */
export function buildEvidence(c: RawIntentCandidate, heat: HeatScore, model: string, now: Date, quality?: QualityResult): IntentEvidence {
  const h = c.heatInputs;
  return {
    version: 1, topic: c.topic, whyTrending: c.whyTrending, discoveredAt: now.toISOString(),
    discovery: { group: c.group, provider: 'xai', model, sources: ['x', 'web'], scope: 'worldwide, any language', promptVersion: SCAN_PROMPT_VERSION },
    observationWindow: { from: new Date(now.getTime() - SCAN_LOOKBACK_HOURS * 3_600_000).toISOString(), to: now.toISOString() },
    measurement: 'estimated', approxPosts: h.approxPosts, sampleSize: h.sampleSize, uniqueAuthors: h.uniqueAuthors,
    top10AuthorShare: h.top10AuthorShare, newAccountShare: h.newAccountShare, repeatedTextShare: h.repeatedTextShare ?? null,
    topThreadShare: h.topThreadShare ?? null, momentum: h.sustained ? 'sustained' : 'spike',
    sampleQuality: sampleAdequate(h) ? 'adequate' : 'thin', xLean: c.xLean, xLeanState: c.xLeanState,
    yesArguments: c.yesArguments ?? [], noArguments: c.noArguments ?? [], neutralPosts: c.neutralPosts ?? null,
    irrelevantPosts: c.irrelevantPosts ?? null, heatFlags: heat.flags, citations: c.citations,
    ...(quality ? { quality } : {}),
  };
}

const emptyGroups = (): Record<IntentGroup, GroupCounts> =>
  Object.fromEntries(INTENT_GROUPS.map((g) => [g, { scanned: 0, valid: 0, stored: 0 }])) as Record<IntentGroup, GroupCounts>;

// ---------------------------------------------------------------------------------------------------------------
// The run

type Draft = LadderItem & { heat: HeatScore; model: string; venue: VenueMatch | null; venueComplete: boolean; counter: CounterCase | null };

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
  const last = await store.lastRunStartedAt(chainId);
  if (last && now.getTime() - Date.parse(last) < config.intervalHours * 3_600_000) {
    return { ...result, skipped: `A run started within the last ${config.intervalHours} hours (${last})` };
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
  let groups: IntentGroup[] = [...INTENT_GROUPS];
  if (plan && enforce) {
    result.budget = {
      enforce, mode: plan.mode, limiting: plan.limiting, allowanceUsd: plan.allowanceUsd, heldUsd: 0, skippedGroups: [], refused: 0, notes: [...plan.notes],
    };
    if (!plan.policy.paidAllowed) {
      return { ...result, skipped: `Budget mode ${plan.mode}: no paid X Intents call this run (${plan.limiting ?? 'no budget is set'})` };
    }
    groups = INTENT_GROUPS.filter((g) => plan.policy.scanGroups.includes(g));
    if (plan.allowanceUsd !== null) groups = groups.slice(0, Math.floor(plan.allowanceUsd / Math.max(0.01, plan.scanEstimateUsd)));
    if (!groups.length) {
      return { ...result, skipped: `Budget: this run's share ($${(plan.allowanceUsd ?? 0).toFixed(2)}) does not cover one scan (about $${plan.scanEstimateUsd.toFixed(2)})` };
    }
    result.budget.skippedGroups = INTENT_GROUPS.filter((g) => !groups.includes(g));
  } else if (plan) {
    result.budget = { enforce, mode: plan.mode, limiting: plan.limiting, allowanceUsd: plan.allowanceUsd, heldUsd: 0, skippedGroups: [], refused: 0, notes: [...plan.notes] };
  }

  // `callsBefore` is the count from earlier runs only; the cap maths use it. `callsToday` is what the run reports.
  const callsBefore = await store.grokCallsToday(chainId);
  result.callsToday = callsBefore;
  if (callsBefore + groups.length > config.dailyCallCap) {
    return { ...result, skipped: `The daily Grok call cap (${config.dailyCallCap}) would be passed: ${callsBefore} used today` };
  }
  const runId = await store.startRun(chainId, config.intervalHours, groups.length);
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
  type Call = { control: GrokCallControl; attempts: number; refused: 'cap' | 'budget' | null };
  /** One Grok call's control: its deadline and its per-attempt gate. `attempts` and `refused` say what happened. */
  const call = (feature: XIntentsFeature, estimate: number, deadlineMs: number): Call => {
    const remaining = deadlineMs - (deps.now().getTime() - started);
    const c: Call = { attempts: 0, refused: null, control: {} };
    const gate: AttemptGate = async () => {
      if (capLeft <= 0) { c.refused = 'cap'; return { ok: false, reason: `the daily Grok call cap (${config.dailyCallCap}) is used up` }; }
      capLeft -= 1;
      if (!deps.budget || !enforce) {
        c.attempts += 1;
        result.grokCalls += 1;
        return { ok: true, onUsage: usage(feature, null, estimate) };
      }
      if (budgetStop || estimate > allowanceLeft + 1e-9) {
        capLeft += 1;
        c.refused = 'budget';
        return { ok: false, reason: `budget: $${estimate.toFixed(2)} does not fit this run's allowance` };
      }
      allowanceLeft -= estimate;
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
      return { ok: true, onUsage: usage(feature, holdId, estimate), settle: () => unhold(holdId) };
    };
    c.control = { signal: AbortSignal.timeout(Math.max(1, remaining)), onUsage: usage(feature, null, estimate), beforeAttempt: gate };
    return c;
  };
  /** A call refused before any attempt made no request: a budget refusal (or the cap), not a provider failure. */
  const refusedOutright = (c: Call) => c.attempts === 0 && c.refused !== null;
  const scanEstimate = plan?.scanEstimateUsd ?? 0;
  const counterEstimate = plan?.counterEstimateUsd ?? 0;

  try {
    result.expired = await store.expireOldDrafts(chainId).catch((error) => { result.errors.push(`expire: ${message(error)}`); return 0; });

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
    const scanned: { candidate: RawIntentCandidate; model: string }[] = [];
    /** Post ids the API cited, per group: only these are timed (a model-written id would give a made-up time). */
    const apiPostIds = new Map<IntentGroup, Set<string>>();
    /** Groups whose scan failed (or returned nothing usable): their live intents cannot be verified this run. */
    const failedGroups = new Set<IntentGroup>();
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
    const live = new Set(await store.liveIntentQuestions(chainId));
    // One price market per coin, threshold and time, however worded (another threshold is a ladder step and stays).
    const priceTwins = new Map<string, string>();
    for (const p of await store.livePriceIntents(chainId)) {
      const key = priceTwinKey(p);
      if (key && !priceTwins.has(key)) priceTwins.set(key, `${p.status} intent ${p.id}`);
    }
    const valid: { candidate: RawIntentCandidate; model: string }[] = [];
    for (const item of scanned) {
      const check = validateCandidate(item.candidate, {
        now, network, liveQuestions: live, blockedElectionCountries: config.blockedElectionCountries,
      });
      if (!check.ok) {
        result.rejected.push({ group: item.candidate.group, question: item.candidate.question, reasons: check.reasons });
        continue;
      }
      const twinKey = priceTwinKey(item.candidate);
      const twin = twinKey ? priceTwins.get(twinKey) : undefined;
      if (twin) {
        result.rejected.push({
          group: item.candidate.group, question: item.candidate.question,
          reasons: [`duplicate price market: same coin, threshold and time as ${twin}`],
        });
        continue;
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
    const units = new Map<string, Draft[]>();
    drafts.forEach((d, i) => {
      const key = d.ladderId ?? `single:${i}`;
      units.set(key, [...(units.get(key) ?? []), d]);
    });
    const ranked = [...units.values()]
      .map((steps) => ({
        steps: [...steps].sort((a, b) => (a.ladderStep ?? 0) - (b.ladderStep ?? 0)),
        heat: Math.max(...steps.map((s) => s.heat.heat)),
        coordinated: steps.some((s) => s.heat.flags.includes('coordinated')),
      }))
      .sort((a, b) => Number(a.coordinated) - Number(b.coordinated) || b.heat - a.heat)
      .flatMap((u) => u.steps);

    // 5. Counter-cases for the top drafts, in parallel. Each call takes one unit of the per-run limit and the daily
    // cap (a failed call still counts), and none starts once the time budget is spent. Drafts without one are stored
    // with counterCase null; a later run fills them (step 7).
    const modeCap = enforce ? plan?.policy.maxCounterCases ?? null : null;
    let perRunLeft = modeCap === null ? config.maxPerRun : Math.min(config.maxPerRun, modeCap);
    // Every scan attempt (retries included) already took its slot of the day's cap in the gate.
    const outOfTime = () => deps.now().getTime() - started >= timeBudget;
    const takeCall = (): 'ok' | 'calls' | 'time' => {
      if (perRunLeft <= 0 || capLeft <= 0 || budgetStop) return 'calls';
      if (outOfTime()) return 'time';
      perRunLeft -= 1;
      return 'ok';
    };
    const counterCase = async (candidate: RawIntentCandidate): Promise<CounterCase | null> => {
      const take = takeCall();
      if (take === 'time') result.skippedForTime += 1;
      if (take !== 'ok') return null;
      const c = call('x-intents.counter-case', counterEstimate, GROK_DEADLINE_MS);
      try {
        return await deps.writeCounterCase(candidate, c.control);
      } catch (error) {
        result.errors.push(`counter-case failed for "${short(candidate.topic)}": ${message(error)}`);
        return null;
      } finally {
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
    await mapLimit(ranked.slice(0, Math.max(0, perRunLeft)), CONCURRENCY, async (d) => {
      d.counter = await counterCase(d.candidate);
      if (d.counter) result.counterCases += 1;
    });

    // 6. Store.
    // Shadow only: the equivalent-market check (spec 2.5) compares each draft with existing intents and with the drafts
    // before it in this run. It is recorded in the quality score and drops nothing.
    let existing: ExistingIntent[] = [];
    if (config.qualityShadow && store.intentsForEquivalence) {
      try {
        existing = await store.intentsForEquivalence(chainId, DEFAULT_REJECTED_WINDOW_DAYS);
      } catch (error) {
        result.errors.push(`equivalence check: could not read existing intents: ${message(error)}`);
      }
    }
    const earlier: ExistingIntent[] = [];
    const rows: NewIntentDraft[] = ranked.map((d, i) => {
      const c = d.candidate;
      // Shadow only: recorded for comparison with the current ranking (spec phase 20, stage 2); nothing depends on it.
      const equivalence = config.qualityShadow ? findEquivalent(c, [...existing, ...earlier], { now }) : undefined;
      earlier.push({ ...c, id: `batch-${i + 1}`, status: 'batch' });
      const quality = config.qualityShadow
        ? scoreQuality({
          candidate: c, heat: d.heat, venue: d.venue, venueSearchComplete: d.venueComplete, now, equivalence,
          // Free: the cited posts' own times, read from their ids (spec 2.2, 4.4).
          momentum: momentumOf(windowCounts(c.citations, now, apiPostIds.get(c.group))),
        })
        : undefined;
      if (quality) result.quality = { ...result.quality, [quality.decision]: (result.quality?.[quality.decision] ?? 0) + 1 };
      return {
        chainId, group: c.group, kind: c.kind, category: categoryFor(c), ladderId: d.ladderId, ladderStep: d.ladderStep,
        topic: c.topic, question: c.question, rule: c.rule, ifUnclear: c.ifUnclear, deadline: c.deadline,
        deadlineTime: c.deadlineTime ?? null, sourceName: c.sourceName, sourceUrl: c.sourceUrl, symbol: c.symbol ?? null,
        threshold: c.threshold ?? null, watchWord: c.watchWord ?? null, heat: d.heat.heat, heatFlags: d.heat.flags,
        xLean: c.xLean, xLeanState: c.xLeanState, approxPosts: c.heatInputs.approxPosts, venue: d.venue, counterCase: d.counter?.text ?? null,
        // Discovery and counter-case citations stay apart (plan 1.4); the settlement source is its own field.
        citations: c.citations, counterCitations: d.counter?.citations ?? [], evidence: buildEvidence(c, d.heat, d.model, now, quality), model: d.model,
      };
    });
    result.drafted = rows.length;
    const stored = rows.length ? await store.insertIntentDrafts(chainId, rows, now) : [];
    result.stored = stored.length;
    if (stored.length < config.targetPerRun) {
      result.belowTarget = `stored ${stored.length} of the ${config.targetPerRun}-draft target (${scanned.length} topics scanned, ${result.rejected.length} rejected)`;
    }
    for (const s of stored) if (result.groups[s.group]) result.groups[s.group].stored += 1;

    // 7. Backfill: earlier fresh drafts still without a counter-case, while calls and time remain. Never fails the run.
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

    // 8. Re-score live intents from this run's scans (idea 8, plan 1.5). Never fails the run. Seen: new heat, active or
    // cooling. Not seen: heat kept, awaiting_update, then stale after STALE_AFTER_MS. Its group's scan failed: unknown.
    // Not being seen never makes an intent inactive. The targeted recheck (x-intents-recheck.ts, a paid call) is built but
    // not wired: it needs a budget hold and call-cap slots.
    try {
      const at = now.toISOString();
      const fresh = scanned.map((s) => ({ c: s.candidate, heat: scoreHeat(s.candidate.heatInputs) }));
      for (const intent of await store.liveIntentsForRescore(chainId)) {
        let best: { score: number; heat: HeatScore } | null = null;
        for (const f of fresh) {
          const score = f.c.topic.trim().toLowerCase() === intent.topic.trim().toLowerCase() ? 1 : matchScore(intent.question, f.c.question);
          if (score >= MIN_OVERLAP && (!best || score > best.score || (score === best.score && f.heat.heat > best.heat.heat))) best = { score, heat: f.heat };
        }
        if (best) {
          const peak = Math.max(intent.peakHeat, best.heat.heat);
          await store.recordObservation(chainId, intent.id, {
            heat: best.heat.heat, flags: best.heat.flags, state: isCooling(best.heat.heat, peak) ? 'cooling' : 'active', at,
            history: [...intent.heatHistory, { at, heat: best.heat.heat }],
          });
          result.rescored += 1;
        } else if (failedGroups.has(intent.group)) {
          await store.recordActivityState(chainId, intent.id, 'unknown', at);
          result.verifyFailed += 1;
        } else {
          const stale = now.getTime() - Date.parse(intent.lastObservedAt) >= STALE_AFTER_MS;
          await store.recordActivityState(chainId, intent.id, stale ? 'stale' : 'awaiting_update', null);
          result.unseen += 1;
        }
      }
    } catch (error) {
      result.errors.push(`re-score: ${message(error)}`);
    }
    result.callsToday = callsBefore + result.grokCalls;
    return result;
  } catch (error) {
    result.errors.push(`run failed: ${message(error)}`);
    throw error;
  } finally {
    await store.finishRun(chainId, runId, {
      grokCalls: result.grokCalls, drafted: result.stored, rejected: result.rejected, errors: result.errors,
    }).catch(() => undefined);
  }
}
