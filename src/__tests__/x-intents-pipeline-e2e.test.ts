/**
 * One mocked run of the whole X Intents V2 pipeline (independent audit follow-up), through the real job, review route
 * and publish code. Only fetch (xAI and venues), the database (an in-memory table), the budget and the chain are stubbed:
 *
 * discovery -> validation -> persistence -> separate enrich pass -> provider failure (interruption) -> recovery pass ->
 * debate, source check, review -> demand scoring -> operator review (route) -> approval -> publication planning ->
 * simulated transaction -> interrupted database write -> on-chain reconciliation -> published.
 *
 * It checks that no market is created twice and that no paid research step is sent twice for a draft; and the negative
 * cases: a blocking settlement conflict, a provider failure, an exhausted budget.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keccak256, type Address, type Hash } from 'viem';
import recordedScan from './fixtures/xai/x-intents-scan-v2-markets-2026-12-05.json';
import debateFx from './fixtures/xai/x-intents-debate-handwritten.json';
import sourceFx from './fixtures/xai/x-intents-source-check-handwritten.json';
import reviewFx from './fixtures/xai/x-intents-review-handwritten.json';
import type { NewIntentDraft, XIntent } from '@/lib/x-intents-types';
import { claimable, CLAIM_TTL_MS, MAX_CLAIMS, newResearch, RETRY_AFTER_MS, type ResearchState } from '@/lib/x-intents-research';
import type { ShadowEvidence } from '@/lib/x-intents-shadow';

// The in-memory x_intents table shared by the job, the review route and the publish run.
const db = vi.hoisted(() => ({ rows: new Map<string, unknown>() }));
const table = () => db.rows as Map<string, XIntent>;
const TWELVE_HOURS = 12 * 3_600_000;
const fresh = (r: XIntent) => Date.now() - Date.parse(r.createdAt) < TWELVE_HOURS;

vi.mock('@/lib/db', () => ({ getSql: () => { throw new Error('the database must not be reached'); } }));
vi.mock('@/lib/x-intents-store', () => ({
  getIntent: async (_c: number, id: string) => structuredClone(table().get(id) ?? null),
  ladderSteps: async (_c: number, ladderId: string) => [...table().values()].filter((r) => r.ladderId === ladderId).map((r) => structuredClone(r)),
  decideIntent: async (_c: number, id: string, decision: 'approved' | 'rejected', edits: { question?: string; rule?: string; ifUnclear?: string } = {}) => {
    const r = table().get(id);
    if (!r || r.status !== 'draft' || !fresh(r)) return 0;
    const unit = r.ladderId ? [...table().values()].filter((x) => x.ladderId === r.ladderId) : [r];
    if (unit.some((x) => x.status !== 'draft' || !fresh(x))) return 0;
    for (const x of unit) Object.assign(x, { status: decision, decidedAt: new Date().toISOString() });
    Object.assign(r, { question: edits.question ?? r.question, rule: edits.rule ?? r.rule, ifUnclear: edits.ifUnclear ?? r.ifUnclear });
    return unit.length;
  },
}));
// The console builds the market it asks the owner to sign, for the same V2.1 target the publish run uses below.
vi.mock('@/lib/v2-creation-target', () => ({ creationTarget: () => TARGET }));

import { runXIntents, type XIntentsJobDeps } from '@/lib/x-intents-job';
import { scanGroup, writeCounterCase } from '@/lib/x-intents-scan';
import { extractDebate } from '@/lib/x-intents-debate';
import { checkSource } from '@/lib/x-intents-source-check';
import { reviewDraft } from '@/lib/x-intents-review';
import { sampleBaseline } from '@/lib/x-intents-baseline';
import { settlementReview } from '@/lib/x-intents-settlement-review';
import {
  buildIntentMarket, planPublish, publishUnit, type IntentMarket, type OnChainTerms, type PublishDeps, type PublishTarget,
} from '@/lib/x-intents-publish';
import { ActionRefused } from '@/lib/admin/action-types';
import { QUEUE_HANDLERS } from '@/lib/admin/queue-actions';

const CHAIN = 5042002;
const SCAN_AT = Date.parse('2026-12-05T10:12:00Z');
const FACTORY = '0x00000000000000000000000000000000000fac70' as Address;
const xUrls = recordedScan.citations.map((c) => c.url).filter((u) => /x\.com\/.+\/status\/\d+/.test(u));

// ---- xAI over fetch: each request is classified by its prompt; source checks can be made to fail at the provider.
type Kind = 'scan' | 'counter-case' | 'debate' | 'source-check' | 'review' | 'baseline' | 'other';
const kindOf = (prompt: string): Kind => prompt.startsWith('You help a prediction market') ? 'scan'
  : prompt.startsWith('A prediction market asks') ? 'counter-case'
    : prompt.includes('Find the real debate on X') ? 'debate'
      : prompt.startsWith('Check whether an official source') ? 'source-check'
        : prompt.includes('Review this draft prediction market') ? 'review'
          : prompt.startsWith('For each numbered topic') ? 'baseline' : 'other';
const sent: { kind: Kind; topic: string }[] = [];
const provider = { sourceCheckDown: false };
const reply = (text: string, citations: string[], usd: number) => new Response(JSON.stringify({
  id: `resp_${randomUUID()}`, model: 'grok-4.7', usage: { cost_in_usd_ticks: Math.round(usd * 1e10) },
  output: [{ type: 'message', content: [{ type: 'output_text', text, annotations: citations.map((url) => ({ type: 'url_citation', url })) }] }],
}), { status: 200, headers: { 'Content-Type': 'application/json' } });
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (!String(url).includes('x.ai')) return new Response(JSON.stringify({ current_page: [], events: [] }), { status: 200 });
  const prompt = String(JSON.parse(String(init?.body ?? '{}')).input?.[0]?.content ?? '');
  const kind = kindOf(prompt);
  sent.push({ kind, topic: prompt.slice(0, 400) });
  switch (kind) {
    case 'scan': return prompt.includes('crypto, stocks') ? reply(recordedScan.text, recordedScan.citations.map((c) => c.url), 0.9) : reply('{"topics":[]}', [], 0.3);
    case 'counter-case': return reply('The case against: the data may not move as expected.', ['https://www.bls.gov/cpi/'], 0.05);
    case 'debate': return reply(JSON.stringify(debateFx.good), debateFx.apiCitations.map((c) => c.url), 0.25);
    case 'source-check':
      if (provider.sourceCheckDown) return new Response('bad request', { status: 400 });
      return reply(JSON.stringify(sourceFx.confirmed), sourceFx.apiCitations.map((c) => c.url), 0.03);
    case 'review': return reply(JSON.stringify(reviewFx.approve), [], 0.02);
    case 'baseline': {
      const n = (prompt.match(/^\d+\. /gm) ?? []).length || 1;
      return reply(JSON.stringify({ topics: Array.from({ length: n }, (_, i) => ({ index: i + 1, posts: xUrls.slice(i * 3, i * 3 + 3) })) }), xUrls.slice(0, n * 3), 0.2);
    }
    default: return reply('{}', [], 0.01);
  }
});
const count = (kind: Kind) => sent.filter((s) => s.kind === kind).length;

// ---- The job's store over the same table.
const RUN = { id: 'run-1', startedAt: new Date(SCAN_AT).toISOString(), finishedAt: new Date(SCAN_AT + 240_000).toISOString() };
function jobStore(): XIntentsJobDeps['store'] {
  return {
    lastRunStartedAt: async () => null, grokCallsToday: async () => 0, startRun: async () => RUN.id,
    takeGrokSlot: async () => true, giveBackGrokSlot: async () => true, finishRun: async () => undefined,
    expireOldDrafts: async () => 0, liveIntentQuestions: async () => [...table().values()].map((r) => r.question),
    livePriceIntents: async () => [], intentsForEquivalence: async () => [],
    insertIntentDrafts: async (_c: number, drafts: NewIntentDraft[]) => drafts.map((d) => {
      const row = {
        ...d, id: randomUUID(), status: 'draft', createdAt: new Date().toISOString(), decidedAt: null, publishedMarketId: null, error: null,
        peakHeat: d.heat, activityState: 'active', lastObservedAt: null, lastVerifiedAt: null, lastVerifyFailedAt: null, heatHistory: [],
      } as XIntent;
      table().set(row.id, row);
      return structuredClone(row);
    }),
    liveIntentsForRescore: async () => [], recordObservation: async () => true, recordActivityState: async () => true,
    xIntentsSchemaReady: async () => true, draftsMissingCounterCase: async () => [],
    setCounterCase: async (_c: number, id: string, text: string) => {
      const r = table().get(id);
      if (!r || r.status !== 'draft' || r.counterCase !== null) return false;
      r.counterCase = text;
      return true;
    },
    latestRun: async () => RUN,
    scanRunDrafts: async () => [...table().values()].map((r) => structuredClone(r)),
    claimResearch: async (_c: number, ids: string[], claim: { claimId: string; passId: string; scanRunId: string; at: string }) => {
      const won: XIntent[] = [];
      for (const id of ids) {
        const r = table().get(id);
        if (!r || r.status !== 'draft' || !r.evidence || !fresh(r)) continue;
        const prior = r.evidence.research ?? null;
        if ((prior?.claims ?? 0) >= MAX_CLAIMS || !claimable(prior, new Date(claim.at))) continue;
        r.evidence.research = {
          ...(prior ?? newResearch(claim.scanRunId, claim.at)), claims: (prior?.claims ?? 0) + 1, state: 'claimed', claimId: claim.claimId,
          runId: claim.passId, claimedAt: claim.at, claimExpiresAt: new Date(Date.parse(claim.at) + CLAIM_TTL_MS).toISOString(), updatedAt: claim.at,
        };
        won.push(structuredClone(r));
      }
      return won;
    },
    saveResearch: async (_c: number, id: string, claimId: string, research: ResearchState, shadow?: ShadowEvidence | null) => {
      const r = table().get(id);
      if (!r || r.status !== 'draft' || !r.evidence || r.evidence.research?.claimId !== claimId) return false;
      r.evidence = { ...r.evidence, research: structuredClone(research), ...(shadow ? { shadow: structuredClone(shadow) } : {}) };
      return true;
    },
  };
}

type Budget = NonNullable<XIntentsJobDeps['budget']>;
const holds = { granted: 0, released: 0 };
const budget = (mode: 'normal' | 'exhausted' = 'normal'): Budget => ({
  plan: async () => ({
    enforce: true, mode, limiting: mode === 'exhausted' ? 'X Intents daily budget' : null, remaining: mode === 'exhausted' ? 0 : 1, allowanceUsd: mode === 'exhausted' ? 0 : 6, notes: [],
    policy: mode === 'exhausted'
      ? { paidAllowed: false, scanGroups: [], maxCounterCases: 0, backfill: false }
      : { paidAllowed: true, scanGroups: ['markets', 'world', 'trending'], maxCounterCases: null, backfill: false },
    scanEstimateUsd: 2, counterEstimateUsd: 0.25,
    estimates: { 'x-intents.debate': 1.3, 'x-intents.source-check': 0.1, 'x-intents.review': 0.05, 'x-intents.baseline': 0.9 },
  }),
  reserve: async () => `h${++holds.granted}`,
  release: async () => { holds.released += 1; },
  reporter: () => async () => undefined,
});

function jobDeps(pass: 'scan' | 'enrich', mode: 'normal' | 'exhausted' = 'normal'): XIntentsJobDeps {
  let n = 0;
  return {
    chainId: CHAIN, network: 'testnet', now: () => new Date(), pass,
    config: {
      intervalHours: 4, dailyCallCap: 60, maxPerRun: 3, targetPerRun: 10, blockedElectionCountries: [], qualityShadow: true,
      shadow: { enrich: true, shortlist: 3, recheck: false, enrichPass: true },
    },
    store: jobStore(),
    scanGroup: (group, control) => scanGroup(group, { ...control, now: new Date() }),
    checkVenues: async () => ({ match: null, complete: true }),
    writeCounterCase: (candidate, control) => writeCounterCase(candidate, control),
    shadow: {
      extractDebate: (candidate, control) => extractDebate(candidate, { ...control, now: new Date() }),
      checkSource: (candidate, control) => checkSource(candidate, { ...control, now: new Date() }),
      reviewDraft: (candidate, ctx, control, validate) => reviewDraft(candidate, ctx, { ...control, validate }),
      sampleBaseline: (topics, control) => sampleBaseline(topics, { ...control, now: new Date() }),
      recheckIntent: async () => { throw new Error('no recheck in this run'); },
    },
    newId: () => `L${++n}`,
    budget: budget(mode),
  };
}

// ---- The chain: createMarkets lands; the factory and the market getters read what landed.
const TARGET: PublishTarget = {
  generation: 'v2.1',
  timing: (closeTime, kind, options) => {
    const liveness = options?.liveness ?? (kind === 'event' ? 86_400n : 7_200n);
    const cutoff = kind === 'crypto' ? 900n : 3_600n;
    const window = kind === 'event' ? 604_800n : kind === 'crypto' ? 21_600n : 1_209_600n;
    return { liveness, voidAfter: closeTime + window + liveness + 172_800n + 7_200n, extraParams: { tradingCutoff: cutoff } };
  },
};
const chain = { markets: new Map<string, { address: Address; market: IntentMarket }>(), transactions: 0 };
const build = (i: XIntent, at: Date | null) => buildIntentMarket(i, at ?? new Date(), { target: TARGET, disputeBond: 25_000_000n, cryptoPolicyVersion: 1, initialLiquidity: 10_000_000n, reconcile: at === null });
function publishDeps(markPublishedFails: boolean): PublishDeps {
  return {
    build, now: () => new Date(),
    createMarkets: async (markets) => {
      chain.transactions += 1;
      const addresses = new Map<string, Address>();
      markets.forEach((m, n) => {
        const address = `0x${String(chain.markets.size + n + 1).padStart(40, 'a')}` as Address;
        chain.markets.set(m.marketId.toLowerCase(), { address, market: m });
        addresses.set(m.marketId.toLowerCase(), address);
      });
      return { hash: `0x${'ab'.repeat(32)}` as Hash, blockNumber: 100n, addresses };
    },
    indexMarket: async () => undefined,
    markPublished: async (entries) => {
      if (markPublishedFails) throw new Error('connection reset');
      let changed = 0;
      for (const e of entries) {
        const r = table().get(e.intentId);
        if (r && (r.status === 'approved' || r.status === 'failed')) { Object.assign(r, { status: 'published', publishedMarketId: e.marketId, error: null }); changed += 1; }
      }
      return changed;
    },
    markFailed: async (ids, error) => { for (const id of ids) Object.assign(table().get(id)!, { status: 'failed', error }); return ids.length; },
    lookupMarkets: async (ids) => new Map(ids.map((id) => [id.toLowerCase(), chain.markets.get(id.toLowerCase())?.address ?? null])),
    beforeSend: async () => null,
    readMarketTerms: async (address): Promise<OnChainTerms> => {
      const m = [...chain.markets.values()].find((x) => x.address === address)!.market;
      return {
        marketId: m.marketId, factory: FACTORY, closeTime: m.closeTime, termsHash: m.termsHash, resolutionSourceHash: m.resolutionSourceHash,
        ancillaryDataHash: keccak256(m.ancillaryData), categoryId: m.categoryId, oraclePolicyId: m.oraclePolicyId,
      };
    },
    factory: FACTORY,
  };
}
async function publishRun(markPublishedFails = false) {
  const approved = [...table().values()].filter((r) => r.status === 'approved');
  const published = [...table().values()].filter((r) => r.status === 'published');
  const { units } = planPublish(approved, published, { perRun: 3, page: 50 });
  const results = [];
  for (const unit of units) results.push(await publishUnit(unit, publishDeps(markPublishedFails)));
  return results;
}

/** The console's approval: prepare, then the run the passkey allowed. */
async function approve(id: string, input: Record<string, unknown> = {}) {
  const { prepare, run } = QUEUE_HANDLERS['intent.approve'];
  try {
    const { payload } = await prepare('testnet', { id, ...input });
    return { status: 200, body: await run('testnet', payload, async () => {}) as unknown as Record<string, unknown> };
  } catch (error) {
    if (!(error instanceof ActionRefused)) throw error;
    return { status: error.status, body: { error: error.message, ...error.extra } as Record<string, unknown> };
  }
}

beforeEach(() => {
  table().clear();
  chain.markets.clear();
  chain.transactions = 0;
  sent.length = 0;
  provider.sourceCheckDown = false;
  holds.granted = 0;
  holds.released = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(SCAN_AT);
  vi.stubEnv('XAI_API_KEY', 'test-key');
  vi.stubEnv('XAI_API_KEY_BACKUP', '');
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('X Intents V2, the whole pipeline once (mocked providers, store, budget and chain)', () => {
  it('discovers, researches across an interruption, is approved, publishes once and reconciles an interrupted write', async () => {
    // 1. Discovery, validation and persistence: the scan stores drafts and leaves Stage C to the enrich pass.
    const scan = await runXIntents(jobDeps('scan'));
    expect(scan.stored).toBeGreaterThanOrEqual(3);
    expect(table().size).toBe(scan.stored);
    for (const k of ['debate', 'source-check', 'review', 'baseline'] as const) expect(count(k)).toBe(0);
    for (const r of table().values()) expect(r.evidence?.scanRunId).toBe(RUN.id);

    // 2. Separate enrichment, interrupted: the provider rejects every source check.
    vi.setSystemTime(SCAN_AT + 10 * 60_000);
    provider.sourceCheckDown = true;
    const pass1 = await runXIntents(jobDeps('enrich'));
    expect(pass1.skipped).toBeUndefined();
    const researched = [...table().values()].filter((r) => r.evidence?.research);
    expect(researched.length).toBeGreaterThan(0);
    const after1 = { debate: count('debate'), review: count('review'), baseline: count('baseline'), sourceCheck: count('source-check') };
    expect(after1.sourceCheck).toBeGreaterThan(0);
    expect(researched.some((r) => r.evidence!.research!.state === 'retryable_failure')).toBe(true);
    // What each researched draft still lacks after the interrupted pass (deferred for budget, or failed).
    const missing = (step: string) => [...table().values()].filter((r) => r.evidence?.research && r.evidence.research.state !== 'completed'
      && !r.evidence.research.completedSteps.includes(step as never)).length;
    const lacking = { debate: missing('debate'), review: missing('review'), baseline: missing('baseline'), counter: missing('counter_case'), source: missing('source_check') };
    expect(lacking.source).toBeGreaterThan(0);

    // A pass before the retry delay claims nothing and sends nothing.
    vi.setSystemTime(SCAN_AT + 20 * 60_000);
    provider.sourceCheckDown = false;
    const early = sent.length;
    await runXIntents(jobDeps('enrich'));
    expect(sent.length).toBe(early);

    // 3. Recovery: after the delay only the missing steps are sent; nothing finished is paid for again.
    vi.setSystemTime(SCAN_AT + 10 * 60_000 + RETRY_AFTER_MS + 60_000);
    const pass2 = await runXIntents(jobDeps('enrich'));
    expect(pass2.skipped).toBeUndefined();
    // Only what was missing is sent again: no finished step is paid for twice (the baseline is one batched call).
    expect(count('debate') - after1.debate).toBe(lacking.debate);
    expect(count('review') - after1.review).toBeLessThanOrEqual(lacking.review + lacking.source);
    expect(count('baseline') - after1.baseline).toBe(lacking.baseline > 0 ? 1 : 0);
    expect(count('source-check') - after1.sourceCheck).toBe(lacking.source);
    // Shortlisted drafts carry Stage C evidence; the others only needed a counter-case.
    const done = [...table().values()].filter((r) => r.evidence?.research?.state === 'completed' && r.evidence.shadow);
    expect(done.length).toBeGreaterThan(0);
    for (const r of done) {
      const sh = r.evidence!.shadow!;
      expect(r.evidence!.research!.scanRunId).toBe(RUN.id);
      expect(sh.debate.status).toBe('done');
      expect(sh.review.status).toBe('done');
      // External demand scoring: the Stage C quality score with the 7-day baseline share.
      expect(sh.momentum.baseline.status).toBe('done');
      expect(sh.quality.version).toMatch(/^x-intents-quality-/);
      expect(r.evidence!.research!.cost.attempts).toBeGreaterThan(0);
    }
    // A finished draft is never researched again.
    const sentBefore = sent.length;
    await runXIntents(jobDeps('enrich'));
    expect(sent.length).toBe(sentBefore);
    expect(holds.released).toBe(holds.granted);

    // 4. Operator review and manual approval through the real route, on a draft with no blocking conflict.
    const pick = done.find((r) => r.kind !== 'price' && settlementReview(r).blocking.length === 0) ?? done.find((r) => settlementReview(r).blocking.length === 0);
    expect(pick).toBeDefined();
    let res = await approve(pick!.id);
    if (res.status === 409) {
      const { body } = res;
      expect(body.blocking).toBeUndefined();
      expect(body.needsAcknowledgement).toBe(true);
      res = await approve(pick!.id, { acknowledged: true });
    }
    expect(res.body.error).toBeUndefined();
    expect(res.status).toBe(200);
    expect(table().get(pick!.id)!.status).toBe('approved');

    // 5. Publication planning and a simulated transaction whose database write is interrupted.
    const first = await publishRun(true);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ status: 'published' });
    expect(first[0].warnings.join(' ')).toMatch(/not marked published: connection reset/);
    expect(chain.transactions).toBe(1);
    expect(table().get(pick!.id)!.status).toBe('approved');

    // 6. The next run reconciles from the chain (terms verified), with no second transaction.
    const second = await publishRun();
    expect(second[0].status).toBe('published');
    expect(chain.transactions).toBe(1);
    const final = table().get(pick!.id)!;
    expect(final.status).toBe('published');
    expect(final.publishedMarketId).toBe(first[0].marketIds[0]);

    // 7. Nothing left to publish, and still exactly one market on chain.
    expect(await publishRun()).toEqual([]);
    expect(chain.markets.size).toBe(1);
  });

  it('a blocking settlement conflict cannot be approved, acknowledged or not, and is never published', async () => {
    await runXIntents(jobDeps('scan'));
    const row = [...table().values()].find((r) => r.kind !== 'price')!;
    row.evidence = { ...row.evidence!, shadow: { sourceCheck: { status: 'done', value: { verdict: 'before_close', reasons: ['published before trading closes'] } } } as never };
    for (const body of [{}, { acknowledged: true }]) {
      const res = await approve(row.id, body);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ blocking: true });
    }
    expect(table().get(row.id)!.status).toBe('draft');
    expect(await publishRun()).toEqual([]);
    expect(chain.transactions).toBe(0);
  });

  it('an exhausted budget sends no research and leaves the drafts waiting for a later pass', async () => {
    await runXIntents(jobDeps('scan'));
    vi.setSystemTime(SCAN_AT + 10 * 60_000);
    const before = sent.length;
    const out = await runXIntents(jobDeps('enrich', 'exhausted'));
    expect(sent.length).toBe(before);
    expect(out.skipped).toMatch(/no paid X Intents call/);
    expect([...table().values()].every((r) => !r.evidence?.research)).toBe(true);
  });
});
