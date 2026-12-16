/**
 * Budget simulation through the real gate (independent audit follow-up). The real job (scan pass, then a separate
 * enrich pass), the real xAI client with its retries and backup key, and the real budget hooks (xIntentsBudget: plan,
 * per-attempt holds, release) run against an in-memory usage ledger that applies the same limits as the SQL reserve()
 * (daily, monthly, per-run cycle cap), holds charged to the UTC day they are taken. Replies bill a set fraction of
 * each call's default estimate. Nothing is sent anywhere.
 *
 * Known simplification: only one recorded scan exists (markets), so every candidate comes from that group's scan; a
 * cycle here makes one 7-day baseline call, where candidates spread over 3 groups would make up to 3.
 *
 * OUT_FILE=<path> writes the scenario table as JSON.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import recordedScan from './fixtures/xai/x-intents-scan-v2-markets-2026-12-05.json';
import debateFx from './fixtures/xai/x-intents-debate-handwritten.json';
import sourceFx from './fixtures/xai/x-intents-source-check-handwritten.json';
import reviewFx from './fixtures/xai/x-intents-review-handwritten.json';
import { attemptCost } from '@/lib/ai-usage';
import type { XaiUsageEvent } from '@/lib/xai';
import type { IntentGroup, NewIntentDraft, XIntent } from '@/lib/x-intents-types';
import { claimable, CLAIM_TTL_MS, MAX_CLAIMS, newResearch, type ResearchState } from '@/lib/x-intents-research';
import type { ShadowEvidence } from '@/lib/x-intents-shadow';

// ---- The in-memory usage ledger (ai_usage), with the semantics of ai-usage-store.ts.
type Row = { id: string; kind: 'attempt' | 'reservation'; feature: string; runId: string | null; status: string; reservedUsd: number; costUsd: number; at: number; reservationId: string | null };
const ledger = vi.hoisted(() => ({ rows: [] as unknown[], refused: [] as { feature: string; usd: number }[], peakOpenUsd: 0 }));
const rows = () => ledger.rows as Row[];
const counted = (r: Row) => (r.kind === 'attempt' ? r.costUsd : ['reserved', 'unreconciled'].includes(r.status) ? r.reservedUsd : 0);
const dayStart = (t: number) => Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), new Date(t).getUTCDate());
const monthStart = (t: number) => Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), 1);
const sum = (pred: (r: Row) => boolean) => rows().filter(pred).reduce((a, r) => a + counted(r), 0);

vi.mock('@/lib/ai-usage-store', () => ({
  usageLedgerReady: async () => true,
  markStaleReservations: async () => 0,
  recentCosts: async () => [],
  spendSummary: async () => {
    const now = Date.now();
    const xi = (r: Row) => r.feature.startsWith('x-intents.');
    return {
      xIntentsDay: sum((r) => xi(r) && r.at >= dayStart(now)), xIntentsMonth: sum((r) => xi(r) && r.at >= monthStart(now)),
      globalDay: sum((r) => r.at >= dayStart(now)), globalMonth: sum((r) => r.at >= monthStart(now)), sinceBalance: 0,
    };
  },
  reserve: async (input: { feature: string; estimateUsd: number; runId?: string | null; limits: { xIntentsDaily: number | null; xIntentsMonthly: number | null; runCapUsd?: number | null } }) => {
    // One synchronous check and insert: the in-memory equivalent of the advisory lock and conditional insert.
    const now = Date.now();
    const est = Math.max(0, input.estimateUsd);
    const l = input.limits;
    const xi = (r: Row) => r.feature.startsWith('x-intents.');
    const fits = (l.xIntentsDaily === null || sum((r) => xi(r) && r.at >= dayStart(now)) + est <= l.xIntentsDaily + 1e-9)
      && (l.xIntentsMonthly === null || sum((r) => xi(r) && r.at >= monthStart(now)) + est <= l.xIntentsMonthly + 1e-9)
      && (l.runCapUsd == null || !input.runId || sum((r) => r.runId === input.runId) + est <= l.runCapUsd + 1e-9);
    if (!fits) { ledger.refused.push({ feature: input.feature, usd: est }); return { ok: false, reason: 'limit' }; }
    const id = randomUUID();
    rows().push({ id, kind: 'reservation', feature: input.feature, runId: input.runId ?? null, status: 'reserved', reservedUsd: est, costUsd: 0, at: now, reservationId: null });
    ledger.peakOpenUsd = Math.max(ledger.peakOpenUsd, rows().filter((r) => r.kind === 'reservation' && r.status === 'reserved').reduce((a, r) => a + r.reservedUsd, 0));
    return { ok: true, id };
  },
  release: async (id: string) => {
    const r = rows().find((x) => x.id === id && x.status === 'reserved');
    if (r) r.status = rows().some((a) => a.kind === 'attempt' && a.reservationId === id) ? 'released' : 'unreconciled';
  },
  cancelReservation: async (id: string) => {
    const r = rows().find((x) => x.id === id && x.status === 'reserved');
    if (r && !rows().some((a) => a.kind === 'attempt' && a.reservationId === id)) r.status = 'released';
  },
  runSpend: async (runId: string) => sum((r) => r.runId === runId),
  usageReporter: (feature: string, extra: { runId?: string | null; reservationId?: string | null; estimateUsd?: number }) => async (event: XaiUsageEvent) => {
    const cost = attemptCost(event, extra.estimateUsd ?? 0);
    rows().push({ id: randomUUID(), kind: 'attempt', feature, runId: extra.runId ?? null, status: cost.status, reservedUsd: 0, costUsd: cost.usd, at: Date.now(), reservationId: extra.reservationId ?? null });
  },
}));

import { runXIntents, type XIntentsJobDeps } from '@/lib/x-intents-job';
import { xIntentsBudget } from '@/lib/x-intents-budget';
import { scanGroup, writeCounterCase } from '@/lib/x-intents-scan';
import { extractDebate } from '@/lib/x-intents-debate';
import { checkSource } from '@/lib/x-intents-source-check';
import { reviewDraft } from '@/lib/x-intents-review';
import { sampleBaseline } from '@/lib/x-intents-baseline';

const CHAIN = 5042002;
const xUrls = recordedScan.citations.map((c) => c.url).filter((u) => /x\.com\/.+\/status\/\d+/.test(u));
/** The default estimate the gate holds for each call, which the replies bill a fraction of. */
const ESTIMATE: Record<string, number> = { scan: 2, 'counter-case': 0.25, debate: 1.3, 'source-check': 0.1, review: 0.05, baseline: 0.3 };

type Faults = { billFactor: number; debate5xx?: number; reviewMainKeyRevoked?: boolean };
const faults: Faults = { billFactor: 0.6 };
const sent: { kind: string; key: string; status: number }[] = [];
const kindOf = (prompt: string) => prompt.startsWith('You help a prediction market') ? 'scan'
  : prompt.startsWith('A prediction market asks') ? 'counter-case'
    : prompt.includes('Find the real debate on X') ? 'debate'
      : prompt.startsWith('Check whether an official source') ? 'source-check'
        : prompt.includes('Review this draft prediction market') ? 'review'
          : prompt.startsWith('For each numbered topic') ? 'baseline' : 'other';
let debateFailures = 0;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (!String(url).includes('x.ai')) return new Response(JSON.stringify({ current_page: [], events: [] }), { status: 200 });
  const prompt = String(JSON.parse(String(init?.body ?? '{}')).input?.[0]?.content ?? '');
  const key = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? (init?.headers as Record<string, string> | undefined)?.authorization ?? '');
  const kind = kindOf(prompt);
  const bill = (text: string, citations: string[], n = 1) => {
    sent.push({ kind, key: key.includes('backup') ? 'backup' : 'main', status: 200 });
    return new Response(JSON.stringify({
      id: `resp_${randomUUID()}`, model: 'grok-4.7', usage: { cost_in_usd_ticks: Math.round((ESTIMATE[kind] ?? 0.01) * n * faults.billFactor * 1e10) },
      output: [{ type: 'message', content: [{ type: 'output_text', text, annotations: citations.map((u) => ({ type: 'url_citation', url: u })) }] }],
    }), { status: 200 });
  };
  const fail = (status: number) => { sent.push({ kind, key: key.includes('backup') ? 'backup' : 'main', status }); return new Response('error', { status }); };
  switch (kind) {
    case 'scan': return prompt.includes('crypto, stocks') ? bill(recordedScan.text, recordedScan.citations.map((c) => c.url)) : bill('{"topics":[]}', []);
    case 'counter-case': return bill('The case against: the data may not move as expected.', ['https://www.bls.gov/cpi/']);
    case 'debate':
      if (debateFailures < (faults.debate5xx ?? 0)) { debateFailures += 1; return fail(503); }
      return bill(JSON.stringify(debateFx.good), debateFx.apiCitations.map((c) => c.url));
    case 'source-check': return bill(JSON.stringify(sourceFx.confirmed), sourceFx.apiCitations.map((c) => c.url));
    case 'review':
      if (faults.reviewMainKeyRevoked && !key.includes('backup')) return fail(401);
      return bill(JSON.stringify(reviewFx.approve), []);
    case 'baseline': {
      const n = (prompt.match(/^\d+\. /gm) ?? []).length || 1;
      return bill(JSON.stringify({ topics: Array.from({ length: n }, (_, i) => ({ index: i + 1, posts: xUrls.slice(i * 3, i * 3 + 3) })) }), xUrls.slice(0, n * 3), n);
    }
    default: return bill('{}', []);
  }
});

// ---- The intent table, run rows and day rows (the store calls the job makes).
const table = new Map<string, XIntent>();
const runs: { id: string; startedAt: string; finishedAt: string | null }[] = [];
const fresh = (r: XIntent) => Date.now() - Date.parse(r.createdAt) < 12 * 3_600_000;
function store(): XIntentsJobDeps['store'] {
  return {
    lastRunStartedAt: async () => null, grokCallsToday: async () => 0,
    startRun: async () => { const id = `run-${runs.length + 1}`; runs.push({ id, startedAt: new Date().toISOString(), finishedAt: null }); return id; },
    takeGrokSlot: async () => true, giveBackGrokSlot: async () => true,
    finishRun: async (_c: number, id: string) => { const r = runs.find((x) => x.id === id); if (r) r.finishedAt = new Date().toISOString(); },
    expireOldDrafts: async () => 0, liveIntentQuestions: async () => [...table.values()].map((r) => r.question), livePriceIntents: async () => [], intentsForEquivalence: async () => [],
    insertIntentDrafts: async (_c: number, drafts: NewIntentDraft[]) => drafts.map((d) => {
      const row = { ...d, id: randomUUID(), status: 'draft', createdAt: new Date().toISOString(), decidedAt: null, publishedMarketId: null, error: null, peakHeat: d.heat,
        activityState: 'active', lastObservedAt: null, lastVerifiedAt: null, lastVerifyFailedAt: null, heatHistory: [] } as XIntent;
      table.set(row.id, row);
      return structuredClone(row);
    }),
    liveIntentsForRescore: async () => [], recordObservation: async () => true, recordActivityState: async () => true, xIntentsSchemaReady: async () => true,
    draftsMissingCounterCase: async () => [],
    setCounterCase: async (_c: number, id: string, text: string) => { const r = table.get(id); if (!r || r.counterCase !== null) return false; r.counterCase = text; return true; },
    latestRun: async (_c: number, id?: string | null) => (id ? runs.find((r) => r.id === id) : runs.at(-1)) ?? null,
    recentRuns: async () => [...runs].reverse(),
    openDayRow: async () => true,
    scanRunDrafts: async () => [...table.values()].map((r) => structuredClone(r)),
    claimResearch: async (_c: number, ids: string[], claim: { claimId: string; passId: string; scanRunId: string; at: string }) => {
      const won: XIntent[] = [];
      for (const id of ids) {
        const r = table.get(id);
        if (!r || r.status !== 'draft' || !r.evidence || !fresh(r)) continue;
        const prior = r.evidence.research ?? null;
        if ((prior?.claims ?? 0) >= MAX_CLAIMS || !claimable(prior, new Date(claim.at))) continue;
        r.evidence.research = { ...(prior ?? newResearch(claim.scanRunId, claim.at)), claims: (prior?.claims ?? 0) + 1, state: 'claimed', claimId: claim.claimId,
          runId: claim.passId, claimedAt: claim.at, claimExpiresAt: new Date(Date.parse(claim.at) + CLAIM_TTL_MS).toISOString(), updatedAt: claim.at };
        won.push(structuredClone(r));
      }
      return won;
    },
    saveResearch: async (_c: number, id: string, claimId: string, research: ResearchState, shadow?: ShadowEvidence | null) => {
      const r = table.get(id);
      if (!r || r.status !== 'draft' || !r.evidence || r.evidence.research?.claimId !== claimId) return false;
      r.evidence = { ...r.evidence, research: structuredClone(research), ...(shadow ? { shadow: structuredClone(shadow) } : {}) };
      return true;
    },
  };
}

type Scenario = { groups: number; shortlist: number; env?: Record<string, string>; faults?: Partial<Faults> };
/** The working shadow-week caps (HANDOFF): $30 a day, $15 a cycle, $2.60 a candidate, one cycle a day. */
const BASE_ENV = {
  X_INTENTS_BUDGET_ENFORCE: 'true', X_INTENTS_DAILY_BUDGET_USD: '30', X_INTENTS_MONTHLY_BUDGET_USD: '300',
  X_INTENTS_MAX_COST_PER_RUN_USD: '15', X_INTENTS_MAX_COST_PER_CANDIDATE_USD: '2.60',
};

function deps(pass: 'scan' | 'enrich', s: Scenario, env: Record<string, string>): XIntentsJobDeps {
  const real = xIntentsBudget(CHAIN, env);
  const groups = (['markets', 'world', 'trending'] as IntentGroup[]).slice(0, s.groups);
  let n = 0;
  return {
    chainId: CHAIN, network: 'testnet', now: () => new Date(), pass,
    config: {
      intervalHours: 24, dailyCallCap: 200, maxPerRun: 3, targetPerRun: 10, blockedElectionCountries: [], qualityShadow: true,
      shadow: { enrich: true, shortlist: s.shortlist, recheck: false, enrichPass: true },
    },
    store: store(),
    scanGroup: (group, control) => scanGroup(group, { ...control, now: new Date() }),
    checkVenues: async () => ({ match: null, complete: true }),
    writeCounterCase: (candidate, control) => writeCounterCase(candidate, control),
    shadow: {
      extractDebate: (candidate, control) => extractDebate(candidate, { ...control, now: new Date() }),
      checkSource: (candidate, control) => checkSource(candidate, { ...control, now: new Date() }),
      reviewDraft: (candidate, ctx, control, validate) => reviewDraft(candidate, ctx, { ...control, validate }),
      sampleBaseline: (topics, control) => sampleBaseline(topics, { ...control, now: new Date() }),
      recheckIntent: async () => { throw new Error('no recheck'); },
    },
    newId: () => `L${++n}`,
    // The real gate; only the scanned groups are chosen here (the real plan scans all three in normal mode).
    budget: { ...real, plan: async (h, now) => { const p = await real.plan(h, now); return { ...p, policy: { ...p.policy, scanGroups: groups } }; } },
  };
}

const report: Record<string, unknown>[] = [];
const money = (v: number) => Math.round(v * 100) / 100;
/** The cycle's money: holds the gate granted (estimates), bills recorded, refusals, and what each candidate cost. */
function measure(name: string, s: Scenario, env: Record<string, string>) {
  const res = rows().filter((r) => r.kind === 'reservation');
  const att = rows().filter((r) => r.kind === 'attempt');
  const perCandidate = [...table.values()].filter((r) => r.evidence?.research).map((r) => money(r.evidence!.research!.cost.billedUsd + r.evidence!.research!.cost.estimatedUsd));
  const row = {
    scenario: name, groups: s.groups, shortlist: s.shortlist,
    // One hold per planned call, no retries: every group's scan, a counter-case for every saved draft, the Stage C
    // steps for the shortlist, and the baseline as the gate priced it (its estimate depends on the topic count).
    plannedHoldUsd: money(s.groups * ESTIMATE.scan + table.size * ESTIMATE['counter-case'] + s.shortlist * (ESTIMATE['source-check'] + ESTIMATE.debate + ESTIMATE.review)
      + res.filter((r) => r.feature === 'x-intents.baseline').reduce((a, r) => a + r.reservedUsd, 0)),
    heldUsd: money(res.reduce((a, r) => a + r.reservedUsd, 0)), holds: res.length, refused: ledger.refused.length,
    billedUsd: money(att.reduce((a, r) => a + r.costUsd, 0)), httpAttempts: att.length,
    cycleCapUsd: Number(env.X_INTENTS_MAX_COST_PER_RUN_USD), perCandidateCapUsd: Number(env.X_INTENTS_MAX_COST_PER_CANDIDATE_USD),
    perCandidateUsd: perCandidate, peakOpenHoldsUsd: money(ledger.peakOpenUsd),
    research: [...table.values()].filter((r) => r.evidence?.research).map((r) => r.evidence!.research!.state),
  };
  report.push(row);
  return row;
}

async function cycle(name: string, s: Scenario, at = Date.parse('2026-12-05T10:12:00Z')) {
  const env = { ...BASE_ENV, X_INTENTS_SHADOW_SHORTLIST: String(s.shortlist), ...s.env };
  Object.assign(faults, { billFactor: 0.6, debate5xx: 0, reviewMainKeyRevoked: false }, s.faults);
  vi.setSystemTime(at);
  const scan = await runXIntents(deps('scan', s, env));
  vi.setSystemTime(at + 10 * 60_000);
  const enrich = await runXIntents(deps('enrich', s, env));
  const m = measure(name, s, env);
  // Refusals made by the pass before any hold (its allowance, the cycle or the per-candidate cap), beside the ledger's.
  Object.assign(m, { passRefused: (scan.budget?.refused ?? 0) + (enrich.budget?.refused ?? 0), enrichSkipped: enrich.skipped ?? null });
  return { scan, enrich, env, m };
}

beforeEach(() => {
  ledger.rows.length = 0;
  ledger.refused.length = 0;
  ledger.peakOpenUsd = 0;
  table.clear();
  runs.length = 0;
  sent.length = 0;
  debateFailures = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.stubEnv('XAI_API_KEY', 'test-key');
  vi.stubEnv('XAI_API_KEY_BACKUP', 'backup-key');
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
afterAll(() => {
  if (process.env.OUT_FILE) writeFileSync(process.env.OUT_FILE, JSON.stringify(report, null, 1));
});

describe('budget through the real gate (mocked providers, in-memory ledger)', () => {
  it('1 group, 1 candidate: everything fits, nothing is refused, the bill stays under the holds', async () => {
    const { m } = await cycle('1 group, 1 candidate', { groups: 1, shortlist: 1 });
    expect(m.refused).toBe(0);
    expect(m.billedUsd).toBeLessThanOrEqual(m.heldUsd);
    expect(m.billedUsd).toBeLessThanOrEqual(m.cycleCapUsd);
    expect(m.research).toContain('completed');
  });

  it('3 groups, 1 candidate', async () => {
    const { m } = await cycle('3 groups, 1 candidate', { groups: 3, shortlist: 1 });
    expect(m.refused).toBe(0);
    expect(m.billedUsd).toBeLessThanOrEqual(m.cycleCapUsd);
  });

  it('3 groups, 3 candidates: the normal full cycle fits the $15 cycle cap and $2.60 per candidate', async () => {
    const { m } = await cycle('3 groups, 3 candidates', { groups: 3, shortlist: 3 });
    expect(m.refused).toBe(0);
    expect(m.heldUsd).toBeLessThanOrEqual(m.cycleCapUsd);
    for (const c of m.perCandidateUsd) expect(c).toBeLessThanOrEqual(m.perCandidateCapUsd);
  });

  it('retries at the $2.60 per-candidate cap: a second $1.30 debate hold does not fit, so the retry waits for a later pass', async () => {
    const { m } = await cycle('retries (503 on the debate), $2.60 per candidate', { groups: 1, shortlist: 1, faults: { debate5xx: 2 } });
    // Each HTTP attempt holds its own estimate; the failed one billed nothing but its hold counted against the cap.
    expect(sent.filter((x) => x.kind === 'debate').map((x) => x.status)).toEqual([503]);
    expect(m.research).toContain('retryable_failure');
    expect(m.billedUsd).toBeLessThanOrEqual(m.cycleCapUsd);
  });

  it('retries at $4 per candidate: the debate succeeds on its third attempt, then the review no longer fits and waits', async () => {
    const { m } = await cycle('retries (2 x 503 on the debate), $4 per candidate', { groups: 1, shortlist: 1, env: { X_INTENTS_MAX_COST_PER_CANDIDATE_USD: '4' }, faults: { debate5xx: 2 } });
    expect(sent.filter((x) => x.kind === 'debate').map((x) => x.status)).toEqual([503, 503, 200]);
    // Three holds for the debate (one per HTTP attempt); the failed attempts bill nothing but count against the cap:
    // $0.25 + $0.10 + 3 x $1.30 = $4.25 taken, so the $0.05 review is deferred.
    expect(rows().filter((r) => r.kind === 'reservation' && r.feature === 'x-intents.debate')).toHaveLength(3);
    expect(sent.some((x) => x.kind === 'review')).toBe(false);
    expect(m.research).toContain('deferred_budget');
    expect(m.billedUsd).toBeLessThanOrEqual(m.cycleCapUsd);
  }, 30_000);

  it('retries at $4.50 per candidate: two 503s on the debate and the research still completes in one pass', async () => {
    const { m } = await cycle('retries (2 x 503 on the debate), $4.50 per candidate', { groups: 1, shortlist: 1, env: { X_INTENTS_MAX_COST_PER_CANDIDATE_USD: '4.5' }, faults: { debate5xx: 2 } });
    expect(sent.filter((x) => x.kind === 'debate').map((x) => x.status)).toEqual([503, 503, 200]);
    expect(sent.filter((x) => x.kind === 'review')).toHaveLength(1);
    expect(m.research).not.toContain('deferred_budget');
    expect(m.research).not.toContain('retryable_failure');
    expect(m.billedUsd).toBeLessThanOrEqual(m.cycleCapUsd);
  }, 30_000);

  it('backup key: a revoked main key moves the review to the backup key, each attempt held', async () => {
    const { m } = await cycle('backup key (401 on the main key)', { groups: 1, shortlist: 1, faults: { reviewMainKeyRevoked: true } });
    const reviews = sent.filter((x) => x.kind === 'review');
    expect(reviews.at(-1)).toMatchObject({ key: 'backup', status: 200 });
    expect(reviews.filter((x) => x.key === 'main' && x.status === 401).length).toBeGreaterThan(0);
    expect(rows().filter((r) => r.kind === 'reservation' && r.feature === 'x-intents.review').length).toBe(reviews.length);
    expect(m.billedUsd).toBeLessThanOrEqual(m.cycleCapUsd);
  }, 30_000);

  it('partial research: a $1.00 per-candidate cap runs the cheap steps and defers the $1.30 debate', async () => {
    const { m } = await cycle('partial ($1.00 per candidate)', { groups: 1, shortlist: 1, env: { X_INTENTS_MAX_COST_PER_CANDIDATE_USD: '1' } });
    expect(sent.some((x) => x.kind === 'debate')).toBe(false);
    const r = [...table.values()].find((x) => x.evidence?.research?.deferredSteps.some((d) => d.step === 'debate'));
    expect(r).toBeDefined();
    for (const c of m.perCandidateUsd) expect(c).toBeLessThanOrEqual(1);
  });

  it('bills over the estimates (x1.8): later holds are refused once the cycle cap is reached; overshoot is bounded by calls in flight', async () => {
    const { m, scan, enrich } = await cycle('bills x1.8 the estimates, $8 cycle cap', { groups: 3, shortlist: 3, env: { X_INTENTS_MAX_COST_PER_RUN_USD: '8' }, faults: { billFactor: 1.8 } });
    // The scans' bills already pass the cap: the counter-cases are refused, and the enrich pass claims nothing.
    expect(scan.budget?.refused).toBeGreaterThan(0);
    expect(enrich.skipped).toMatch(/^nothing claimed/);
    expect(enrich.budget?.cycle).toMatchObject({ capUsd: 8 });
    expect(sent.some((x) => ['debate', 'source-check', 'review', 'baseline'].includes(x.kind))).toBe(false);
    // A hold is checked against bills already recorded, so only calls already in flight can overshoot: at most the
    // excess of the largest concurrent batch (the three scans, each $2.00 held and $3.60 billed).
    expect(m.billedUsd).toBeGreaterThan(m.cycleCapUsd);
    expect(m.billedUsd).toBeLessThanOrEqual(m.cycleCapUsd + 3 * ESTIMATE.scan * 0.8 + 1e-6);
  });

  it('deferred across UTC midnight: the debate left at 23:58 runs after midnight and is charged to the new day', async () => {
    const s = { groups: 1, shortlist: 1, env: { X_INTENTS_DAILY_BUDGET_USD: '3' } };
    const env = { ...BASE_ENV, X_INTENTS_SHADOW_SHORTLIST: '1', ...s.env };
    Object.assign(faults, { billFactor: 0.6, debate5xx: 0, reviewMainKeyRevoked: false });
    vi.setSystemTime(Date.parse('2026-12-05T23:40:00Z'));
    await runXIntents(deps('scan', s, env));
    vi.setSystemTime(Date.parse('2026-12-05T23:58:00Z'));
    await runXIntents(deps('enrich', s, env));
    expect(sent.some((x) => x.kind === 'debate')).toBe(false);
    const day1 = sum((r) => r.feature.startsWith('x-intents.') && r.at < Date.parse('2026-12-06T00:00:00Z'));
    expect(day1).toBeLessThanOrEqual(3 + 1e-9);
    vi.setSystemTime(Date.parse('2026-12-06T00:20:00Z'));
    const next = await runXIntents(deps('enrich', s, env));
    expect(next.skipped).toBeUndefined();
    const debates = rows().filter((r) => r.feature === 'x-intents.debate');
    expect(debates.length).toBeGreaterThan(0);
    for (const r of debates) expect(r.at).toBeGreaterThanOrEqual(Date.parse('2026-12-06T00:00:00Z'));
    // Still the scan's cycle: the holds carry its run id.
    expect(new Set(debates.map((r) => r.runId))).toEqual(new Set(['run-1']));
    measure('deferred across UTC midnight ($3 day)', s, env);
  });
});
