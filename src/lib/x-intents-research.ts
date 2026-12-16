/**
 * Recoverable Stage C research for one stored draft (independent audit, phase 4). Pure: the state machine and its
 * rules; the store applies them atomically (x-intents-store.ts claimResearch, saveResearch).
 *
 * A claim is a lease, not a one-time mark: it carries a claim id and an expiry. A worker that dies leaves the lease to
 * expire, and the next pass resumes the draft, skipping every step already done (their results are kept here). Writes
 * name the claim id, so a stale worker whose lease was taken over cannot overwrite newer results.
 */

export const RESEARCH_VERSION = 1;
/** How long a claim holds a draft. A pass ends inside the route's 300 s, so 10 minutes only covers a dead worker. */
export const CLAIM_TTL_MS = 10 * 60_000;
/** A failed step is retried after this long, at most MAX_ATTEMPTS claims in all. */
export const RETRY_AFTER_MS = 15 * 60_000;
export const MAX_ATTEMPTS = 3;
/**
 * Leases a draft may ever be given. `attempts` counts only passes that settled; a pass killed mid-step never settles,
 * so expired-lease takeovers are bounded separately, by this count, raised in the claim itself.
 */
export const MAX_CLAIMS = 5;

export type ResearchStep = 'counter_case' | 'baseline' | 'debate' | 'source_check' | 'review';
export const RESEARCH_STEPS: readonly ResearchStep[] = ['counter_case', 'baseline', 'debate', 'source_check', 'review'];

export type ResearchStatus =
  | 'pending' | 'claimed' | 'processing' | 'partially_completed' | 'completed'
  | 'deferred_budget' | 'deferred_time' | 'retryable_failure' | 'permanent_failure';

export type ResearchCostTally = { attempts: number; billedUsd: number; estimatedUsd: number; reservedUsd: number; unknownAttempts: number };

export type ResearchState = {
  version: typeof RESEARCH_VERSION;
  state: ResearchStatus;
  /** The scan run whose draft this is. */
  scanRunId: string;
  /** The pass (enrich run, or the scan run when no enrich row exists) that holds or last held the claim. */
  runId: string | null;
  claimId: string | null;
  claimedAt: string | null;
  claimExpiresAt: string | null;
  completedSteps: ResearchStep[];
  failedSteps: { step: ResearchStep; error: string; permanent: boolean; at: string }[];
  /** Steps left for later and why (budget, time, a disabled flag). */
  deferredSteps: { step: ResearchStep; reason: string }[];
  /** Passes that sent a request for this draft and settled (three, then permanent_failure). */
  attempts: number;
  /** Leases taken on this draft, by any pass (raised in the claim statement). Older states have none: 0. */
  claims?: number;
  nextEligibleAt: string | null;
  /** Everything spent on this draft's research so far, across passes. Billed, estimated and unknown are kept apart. */
  cost: ResearchCostTally;
  completedAt: string | null;
  updatedAt: string;
  /** Results of finished steps, reused on resume so no paid step runs twice. Shapes are the shadow step values. */
  results: Partial<Record<ResearchStep, unknown>>;
};

export const zeroCost = (): ResearchCostTally => ({ attempts: 0, billedUsd: 0, estimatedUsd: 0, reservedUsd: 0, unknownAttempts: 0 });

export function newResearch(scanRunId: string, at: string): ResearchState {
  return {
    version: RESEARCH_VERSION, state: 'pending', scanRunId, runId: null, claimId: null, claimedAt: null, claimExpiresAt: null,
    completedSteps: [], failedSteps: [], deferredSteps: [], attempts: 0, nextEligibleAt: null, cost: zeroCost(), completedAt: null,
    updatedAt: at, results: {},
  };
}

/** States a new claim may take: work left and no live lease. */
const CLAIMABLE: ResearchStatus[] = ['pending', 'partially_completed', 'deferred_budget', 'deferred_time', 'retryable_failure'];

/** Whether a pass may claim this draft now (the store's SQL applies the same rule). */
export function claimable(r: ResearchState | null | undefined, now: Date): boolean {
  if (!r) return true;
  if (r.state === 'completed' || r.state === 'permanent_failure') return false;
  if ((r.claims ?? 0) >= MAX_CLAIMS) return false;
  if (r.state === 'claimed' || r.state === 'processing') return r.claimExpiresAt !== null && Date.parse(r.claimExpiresAt) <= now.getTime();
  if (!CLAIMABLE.includes(r.state)) return false;
  return r.nextEligibleAt === null || Date.parse(r.nextEligibleAt) <= now.getTime();
}

/**
 * A draft whose lease expired after its last allowed claim: passes were killed (or could not save) every time. Nothing
 * may claim it again, so it is shown as abandoned for the operator instead of waiting for ever.
 */
export function abandoned(r: ResearchState | null | undefined, now: Date): boolean {
  return Boolean(r && (r.state === 'claimed' || r.state === 'processing') && (r.claims ?? 0) >= MAX_CLAIMS
    && r.claimExpiresAt !== null && Date.parse(r.claimExpiresAt) <= now.getTime());
}

/** The steps a pass still has to run, in order: every step not completed and not permanently failed. */
export function remainingSteps(r: ResearchState | null | undefined, wanted: readonly ResearchStep[]): ResearchStep[] {
  const done = new Set(r?.completedSteps ?? []);
  const dead = new Set((r?.failedSteps ?? []).filter((f) => f.permanent).map((f) => f.step));
  return wanted.filter((s) => !done.has(s) && !dead.has(s));
}

export type StepOutcome =
  | { step: ResearchStep; status: 'done'; value: unknown }
  | { step: ResearchStep; status: 'failed'; error: string; permanent?: boolean }
  | { step: ResearchStep; status: 'deferred_budget' | 'deferred_time' | 'disabled'; reason: string }
  | { step: ResearchStep; status: 'not_applicable' };

/**
 * One finished step, saved at once with the lease kept (state processing), so a pass that dies later keeps it and the
 * next pass skips it. A failure or deferral is only recorded at the end of the pass (settleResearch).
 */
export function recordStep(prev: ResearchState, step: ResearchStep, value: unknown, cost: ResearchCostTally, now: Date): ResearchState {
  const completed = new Set([...prev.completedSteps, step]);
  return {
    ...prev, state: 'processing', completedSteps: RESEARCH_STEPS.filter((s) => completed.has(s)),
    results: value === undefined ? prev.results : { ...prev.results, [step]: value }, cost, updatedAt: now.toISOString(),
  };
}

/**
 * The state after one pass: done steps are added (with their results), failures counted, deferrals recorded, and the
 * overall state decided. A step that failed MAX_ATTEMPTS times becomes permanent. `dispatched`: the pass sent at least
 * one paid request for this draft; only such passes count toward MAX_ATTEMPTS (a pass that only deferred did nothing).
 * A permanently failed step stays visible: the draft ends as permanent_failure, never as completed.
 */
export function settleResearch(
  prev: ResearchState, outcomes: StepOutcome[], wanted: readonly ResearchStep[], cost: ResearchCostTally, now: Date, dispatched: boolean,
): ResearchState {
  const at = now.toISOString();
  const completed = new Set(prev.completedSteps);
  const results = { ...prev.results };
  const failed = prev.failedSteps.filter((f) => !outcomes.some((o) => o.step === f.step && (o.status === 'done' || o.status === 'not_applicable')));
  const deferred: ResearchState['deferredSteps'] = [];
  for (const o of outcomes) {
    if (o.status === 'done') {
      completed.add(o.step);
      results[o.step] = o.value;
    } else if (o.status === 'not_applicable') completed.add(o.step);
    else if (o.status === 'failed') {
      const tries = failed.filter((f) => f.step === o.step).length + 1;
      failed.push({ step: o.step, error: o.error.slice(0, 300), permanent: Boolean(o.permanent) || tries >= MAX_ATTEMPTS, at });
    } else deferred.push({ step: o.step, reason: o.reason });
  }
  const attempts = prev.attempts + (dispatched ? 1 : 0);
  const left = remainingSteps({ ...prev, completedSteps: [...completed], failedSteps: failed }, wanted);
  const retryable = failed.some((f) => !f.permanent && left.includes(f.step));
  const deadStep = failed.some((f) => f.permanent && wanted.includes(f.step) && !completed.has(f.step));
  let state: ResearchStatus;
  if (!left.length) state = deadStep ? 'permanent_failure' : 'completed';
  else if (retryable && attempts >= MAX_ATTEMPTS) state = 'permanent_failure';
  else if (retryable) state = 'retryable_failure';
  else if (outcomes.some((o) => o.status === 'deferred_budget')) state = 'deferred_budget';
  else if (outcomes.some((o) => o.status === 'deferred_time')) state = 'deferred_time';
  else if (completed.size > 0) state = 'partially_completed';
  else state = 'pending';
  return {
    ...prev, state, attempts, completedSteps: RESEARCH_STEPS.filter((s) => completed.has(s)), failedSteps: failed, deferredSteps: deferred,
    results, cost, claimId: null, claimExpiresAt: null, updatedAt: at,
    nextEligibleAt: state === 'retryable_failure' ? new Date(now.getTime() + RETRY_AFTER_MS).toISOString() : null,
    completedAt: state === 'completed' ? at : prev.completedAt,
  };
}

/**
 * Most useful first (independent audit, phase 5): the counter-case, then the source check (it can block a market),
 * then the debate, the review (it reads both) and the 7-day baseline share.
 */
export const STEP_PRIORITY: readonly ResearchStep[] = ['counter_case', 'source_check', 'debate', 'review', 'baseline'];

/**
 * Which of a draft's remaining steps fit what it may still spend (its per-candidate cap left, and what the pass may
 * still hold): in priority order, each step that fits is taken, and one that does not is left for later without
 * blocking cheaper steps behind it. An unaffordable counter-case no longer stops all of Stage C.
 */
export function planSteps(steps: { step: ResearchStep; estimateUsd: number }[], leftUsd: number): { run: ResearchStep[]; deferred: { step: ResearchStep; reason: string }[] } {
  const ordered = [...steps].sort((a, b) => STEP_PRIORITY.indexOf(a.step) - STEP_PRIORITY.indexOf(b.step));
  const run: ResearchStep[] = [];
  const deferred: { step: ResearchStep; reason: string }[] = [];
  let left = leftUsd;
  for (const s of ordered) {
    const est = Math.max(0, s.estimateUsd);
    if (est <= left + 1e-9) {
      run.push(s.step);
      left -= est;
    } else deferred.push({ step: s.step, reason: `about $${est.toFixed(2)} does not fit the $${Math.max(0, left).toFixed(2)} left for this candidate` });
  }
  return { run, deferred };
}

/** What a draft has spent so far, as the per-candidate cap counts it: billed, estimated and still held. */
export const spentOf = (c: ResearchCostTally) => c.billedUsd + c.estimatedUsd + c.reservedUsd;

/** Adds one pass's cost to the running total. */
export function addCost(a: ResearchCostTally, b: Partial<ResearchCostTally>): ResearchCostTally {
  return {
    attempts: a.attempts + (b.attempts ?? 0), billedUsd: a.billedUsd + (b.billedUsd ?? 0), estimatedUsd: a.estimatedUsd + (b.estimatedUsd ?? 0),
    reservedUsd: a.reservedUsd + (b.reservedUsd ?? 0), unknownAttempts: a.unknownAttempts + (b.unknownAttempts ?? 0),
  };
}
