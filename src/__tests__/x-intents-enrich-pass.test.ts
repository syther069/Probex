import { describe, expect, it, vi } from 'vitest';
import {
  buildEvidence, draftFromStored, LAST_CALL_START_MS, runXIntents, type GrokCallControl, type XIntentsJobDeps,
} from '@/lib/x-intents-job';
import { shadowConfig } from '@/lib/x-intents-shadow';
import { scoreHeat } from '@/lib/x-intents-rules';
import { scoreQuality } from '@/lib/x-intents-quality';
import { momentumOf, windowCounts } from '@/lib/x-intents-windows';
import type { ScanResult } from '@/lib/x-intents-scan';
import type { IntentGroup, NewIntentDraft, RawIntentCandidate, XIntent } from '@/lib/x-intents-types';
import { claimable, CLAIM_TTL_MS, MAX_ATTEMPTS, MAX_CLAIMS, newResearch, type ResearchState } from '@/lib/x-intents-research';
import type { ShadowEvidence } from '@/lib/x-intents-shadow';

// Live run 2026-12-14: the scan took 187 s, so the counter-cases and Stage C calls started at 207 s and the 255 s
// abort cut four of them off. These tests pin the two fixes: no call starts without a minute of headroom, and Stage C
// work can run in its own enrich pass (X_INTENTS_ENRICH_PASS) over the last scan's stored drafts.

const CHAIN = 5042002;
const NOW = new Date('2026-12-05T16:00:00Z');

const base = (over: Partial<RawIntentCandidate> = {}): RawIntentCandidate => ({
  group: 'markets', topic: 'Fed December decision', whyTrending: 'w',
  question: 'Will the FOMC statement on December 9, 2026 raise the federal funds target range?', kind: 'event',
  deadline: '2026-12-09', deadlineTime: null, rule: 'YES if the FOMC statement raises the target range.', ifUnclear: 'UNDETERMINED',
  sourceName: 'Federal Reserve', sourceUrl: 'https://www.federalreserve.gov/monetarypolicy.htm', xLean: 0.7, xLeanState: 'available',
  heatInputs: { approxPosts: 20000, uniqueAuthors: 40, sampleSize: 50, top10AuthorShare: 0.2, newAccountShare: 0, sustained: true },
  symbol: null, threshold: null, watchWord: null, citations: [{ url: 'https://x.com/a/status/1', title: null, kind: 'x' }],
  ...over,
});
const cpi = base({ topic: 'CPI', question: 'Will US CPI for November 2026 exceed 3.0%?', rule: 'YES if the BLS reports CPI above 3.0%.', deadline: '2026-12-10' });

const attempt = async (ctl?: GrokCallControl): Promise<boolean> => {
  const permit = ctl?.beforeAttempt ? await ctl.beforeAttempt({ keySlot: 'main' }) : null;
  if (permit && !permit.ok) return false;
  await permit?.settle?.();
  return true;
};

const scan = (group: IntentGroup, candidates: RawIntentCandidate[], apiCitations: { url: string }[] = []): ScanResult =>
  ({ group, candidates: candidates.map((c) => ({ ...c, group })), errors: [], model: 'grok-test', apiCitations });

const extraction = {
  version: 'x-intents-debate-1', measurement: 'estimated', structure: 'scheduled_decision', rejectReason: null, matchesQuestion: true,
  recent: null, whyGrowing: null, uncertainEvent: null, disputedOutcome: null, whyTradersCare: null,
  yesArguments: [{ text: 'y1', postUrl: 'https://x.com/i/status/11', grounded: true }],
  noArguments: [{ text: 'n1', postUrl: 'https://x.com/i/status/13', grounded: true }],
  upcoming: null, settlementSource: null, countsConsistent: true,
  counts: { postsRead: 60, relevant: 50, yes: 20, no: 20, neutral: 5, uncertain: 5, irrelevant: 10, yesAuthors: 18, noAuthors: 17, uniqueAuthors: 40, conversations: 3 },
};
const review = { version: 'x-intents-review-1', items: {}, strongestRejectReason: 'r', grokDecision: 'APPROVE', reasons: [], rewrite: null, final: 'APPROVE', finalReasons: ['reviewer: APPROVE'] };
const shadowDeps = (): NonNullable<XIntentsJobDeps['shadow']> => ({
  extractDebate: vi.fn(async (_c, ctl) => ((await attempt(ctl))
    ? { ok: true as const, debate: extraction as never, model: 'grok-test', apiCitations: [] }
    : { ok: false as const, error: 'not attempted' })),
  checkSource: vi.fn(async (_c, ctl) => ((await attempt(ctl)) ? { ok: true as const, check: null, skipped: 'test' } : { ok: false as const, error: 'not attempted' })),
  reviewDraft: vi.fn(async (_c, _ctx, ctl) => ((await attempt(ctl))
    ? { ok: true as const, first: review as never, second: null, calls: 1, final: 'APPROVE' as const, rewrite: null }
    : { ok: false as const, error: 'not attempted', calls: 1 })),
  sampleBaseline: vi.fn(async (topics, ctl) => ((await attempt(ctl))
    ? { ok: true as const, posts: new Map<number, { url: string }[]>(topics.map((_t: unknown, i: number) => [i, []])), model: 'grok-test' }
    : { ok: false as const, error: 'not attempted' })),
  recheckIntent: vi.fn(async () => ({ kind: 'no_evidence' as const, reasons: [] })),
});

/** A draft as the scan stored it: its evidence keeps the heat inputs, the venue-search result and the grounded post ids. */
const stored = (c: RawIntentCandidate, id: string, over: Partial<XIntent> = {}): XIntent => {
  const heat = scoreHeat(c.heatInputs);
  return {
    id, chainId: CHAIN, status: 'draft', group: c.group, kind: c.kind, category: 'ECONOMICS', ladderId: null, ladderStep: null,
    topic: c.topic, question: c.question, rule: c.rule, ifUnclear: c.ifUnclear, deadline: c.deadline, deadlineTime: c.deadlineTime ?? null,
    sourceName: c.sourceName, sourceUrl: c.sourceUrl, symbol: null, threshold: null, watchWord: null, heat: heat.heat, heatFlags: heat.flags,
    peakHeat: heat.heat, xLean: c.xLean, xLeanState: c.xLeanState, approxPosts: c.heatInputs.approxPosts, venue: null, counterCase: null,
    citations: c.citations, counterCitations: [],
    evidence: { ...buildEvidence(c, heat, 'grok-test', NOW), venueSearchComplete: true, groundedPostIds: ['1'] },
    activityState: 'active', lastObservedAt: NOW.toISOString(), lastVerifiedAt: NOW.toISOString(), lastVerifyFailedAt: null, heatHistory: [],
    model: 'grok-test', createdAt: '2026-12-05T15:58:00.000Z', decidedAt: null, publishedMarketId: null, error: null, ...over,
  };
};

type Store = XIntentsJobDeps['store'];
const RUN = { id: 'run-1', startedAt: '2026-12-05T15:55:00.000Z', finishedAt: '2026-12-05T15:59:30.000Z' };
const on = { qualityShadow: true, shadow: { enrich: true, shortlist: 3, recheck: false, enrichPass: true } };

/**
 * An in-memory store whose claims follow the same rules as the SQL in x-intents-store.ts (claimResearch, saveResearch):
 * a lease per draft, taken only when the research is free, and writes only under the claim that holds it. It shows
 * the job uses leases correctly; it does not prove the SQL is atomic in Postgres.
 */
function memoryStore(rows: XIntent[], clock: () => Date) {
  const byId = new Map(rows.map((r) => [r.id, structuredClone(r)]));
  const claimResearch = vi.fn(async (_chain: number, ids: string[], claim: { claimId: string; passId: string; scanRunId: string; at: string }) => {
    const won: XIntent[] = [];
    for (const id of ids) {
      const r = byId.get(id);
      if (!r || r.status !== 'draft' || !r.evidence) continue;
      const prior = r.evidence.research ?? null;
      if (prior && prior.attempts >= MAX_ATTEMPTS && !['claimed', 'processing'].includes(prior.state)) continue;
      if ((prior?.claims ?? 0) >= MAX_CLAIMS) continue;
      if (!claimable(prior, new Date(claim.at))) continue;
      r.evidence.research = {
        ...(prior ?? newResearch(claim.scanRunId, claim.at)), claims: (prior?.claims ?? 0) + 1, state: 'claimed', claimId: claim.claimId, runId: claim.passId, claimedAt: claim.at,
        claimExpiresAt: new Date(Date.parse(claim.at) + CLAIM_TTL_MS).toISOString(), updatedAt: claim.at,
      };
      won.push(structuredClone(r));
    }
    return won;
  });
  const saveResearch = vi.fn(async (_chain: number, id: string, claimId: string, research: ResearchState, shadow?: ShadowEvidence | null) => {
    const r = byId.get(id);
    if (!r || r.status !== 'draft' || !r.evidence || r.evidence.research?.claimId !== claimId) return false;
    r.evidence = { ...r.evidence, research: structuredClone(research), ...(shadow ? { shadow: structuredClone(shadow) } : {}) };
    return true;
  });
  const setCounterCase = vi.fn(async (_chain: number, id: string, text: string) => {
    const r = byId.get(id);
    if (!r || r.status !== 'draft' || r.counterCase !== null) return false;
    r.counterCase = text;
    return true;
  });
  void clock;
  return { byId, claimResearch, saveResearch, setCounterCase, scanRunDrafts: vi.fn(async () => [...byId.values()].map((r) => structuredClone(r))) };
}

function harness(over: { store?: Partial<Store>; cfg?: Partial<XIntentsJobDeps['config']>; rows?: XIntent[]; scans?: Partial<Record<IntentGroup, ScanResult>> } = {}) {
  const inserted: NewIntentDraft[] = [];
  const clock = { now: NOW.getTime() };
  const mem = memoryStore(over.rows ?? [stored(base(), 'd1'), stored(cpi, 'd2', { counterCase: 'already argued' })], () => new Date(clock.now));
  const store: Store = {
    lastRunStartedAt: vi.fn(async () => null),
    grokCallsToday: vi.fn(async () => 3),
    startRun: vi.fn(async () => 'run-new'),
    finishRun: vi.fn(async () => undefined),
    takeGrokSlot: vi.fn(async () => true),
    giveBackGrokSlot: vi.fn(async () => true),
    expireOldDrafts: vi.fn(async () => 0),
    liveIntentQuestions: vi.fn(async () => []),
    livePriceIntents: vi.fn(async () => []),
    insertIntentDrafts: vi.fn(async (_chain: number, drafts: NewIntentDraft[]) => {
      inserted.push(...drafts);
      return drafts.map((d, i) => ({ ...d, id: `i${i}` }) as unknown as XIntent);
    }),
    liveIntentsForRescore: vi.fn(async () => []),
    recordObservation: vi.fn(async () => true),
    recordActivityState: vi.fn(async () => true),
    xIntentsSchemaReady: vi.fn(async () => true),
    draftsMissingCounterCase: vi.fn(async () => []),
    setCounterCase: mem.setCounterCase,
    latestRun: vi.fn(async () => RUN),
    scanRunDrafts: mem.scanRunDrafts,
    claimResearch: mem.claimResearch,
    saveResearch: mem.saveResearch,
    ...over.store,
  };
  const scans = { markets: scan('markets', [base()]), world: scan('world', []), trending: scan('trending', []), ...over.scans };
  const deps: XIntentsJobDeps = {
    chainId: CHAIN,
    network: 'testnet',
    now: () => new Date(clock.now),
    config: { intervalHours: 24, dailyCallCap: 30, maxPerRun: 2, targetPerRun: 1, blockedElectionCountries: [], ...on, ...over.cfg },
    store,
    scanGroup: vi.fn(async (group: IntentGroup, ctl?: GrokCallControl) => {
      await attempt(ctl);
      return scans[group];
    }),
    checkVenues: vi.fn(async () => ({ match: null, complete: true })),
    writeCounterCase: vi.fn(async (c: RawIntentCandidate, ctl?: GrokCallControl) => ((await attempt(ctl))
      ? { text: `against ${c.topic}`, citations: [{ url: 'https://www.bls.gov/x', title: 'BLS', kind: 'web' as const }] }
      : null)),
    shadow: shadowDeps(),
    newId: (() => { let n = 0; return () => `L${++n}`; })(),
  };
  return { deps, store, inserted, mem, clock };
}

describe('X_INTENTS_ENRICH_PASS config', () => {
  it('is off unless set to true', () => {
    expect(shadowConfig({}).enrichPass).toBe(false);
    expect(shadowConfig({ X_INTENTS_ENRICH_PASS: 'true' }).enrichPass).toBe(true);
    expect(shadowConfig({ X_INTENTS_ENRICH_PASS: 'yes' }).enrichPass).toBe(false);
  });
});

describe('call headroom (live run 2026-12-14)', () => {
  it('starts no call with less than a minute before the 255 s abort', () => {
    expect(LAST_CALL_START_MS).toBe(195_000);
  });

  it('a scan that ends past the last start time leaves its counter-cases unstarted, not cut off', async () => {
    const h = harness({ cfg: { qualityShadow: false, shadow: undefined } });
    let clock = NOW.getTime();
    h.deps.now = () => new Date(clock);
    h.deps.scanGroup = vi.fn(async (group: IntentGroup, ctl?: GrokCallControl) => {
      await attempt(ctl);
      if (group === 'markets') clock += LAST_CALL_START_MS + 5_000;
      return scan(group, group === 'markets' ? [base()] : []);
    });
    const out = await runXIntents(h.deps);
    expect(h.deps.writeCounterCase).not.toHaveBeenCalled();
    expect(out.skippedForTime).toBe(1);
    expect(h.inserted).toHaveLength(1);
    expect(h.inserted[0].counterCase).toBeNull();
  });

  it('shadow calls are not started past the last start time either', async () => {
    const h = harness({ cfg: { shadow: { enrich: true, shortlist: 3, recheck: false } } });
    let clock = NOW.getTime();
    h.deps.now = () => new Date(clock);
    h.deps.scanGroup = vi.fn(async (group: IntentGroup, ctl?: GrokCallControl) => {
      await attempt(ctl);
      if (group === 'markets') clock += LAST_CALL_START_MS;
      return scan(group, group === 'markets' ? [base()] : []);
    });
    const out = await runXIntents(h.deps);
    expect(h.deps.shadow!.extractDebate).not.toHaveBeenCalled();
    expect(h.deps.shadow!.sampleBaseline).not.toHaveBeenCalled();
    expect(out.shadow?.calls).toBe(0);
  });
});

describe('scan pass with X_INTENTS_ENRICH_PASS', () => {
  it('leaves Stage C work to the enrich pass and stores what that pass needs', async () => {
    const h = harness({ scans: { markets: scan('markets', [base()], [{ url: 'https://x.com/a/status/1' }, { url: 'https://x.com/b/status/9' }]) } });
    const out = await runXIntents(h.deps);
    for (const fn of Object.values(h.deps.shadow!)) expect(fn).not.toHaveBeenCalled();
    expect(out.shadow).toBeUndefined();
    expect(out.shadowDeferred).toBe(true);
    expect(out.counterCases).toBe(1);
    // Only the draft's own citations that the API also cited count as grounded.
    expect(h.inserted[0].evidence).toMatchObject({ venueSearchComplete: true, groundedPostIds: ['1'], scanRunId: 'run-new' });
    // The scan says which run's drafts wait for research.
    expect(out.enrichPending).toEqual({ scanRunId: 'run-new', drafts: 1 });
    expect(h.store.claimResearch).not.toHaveBeenCalled();
  });

  it('without the flag, Stage C runs inside the scan as before', async () => {
    const h = harness({ cfg: { shadow: { enrich: true, shortlist: 3, recheck: false } } });
    const out = await runXIntents(h.deps);
    expect(h.deps.shadow!.extractDebate).toHaveBeenCalled();
    expect(out.shadowDeferred).toBeUndefined();
  });
});

describe('a stored draft rebuilt for the enrich pass', () => {
  it('scores exactly as the scan scored it', async () => {
    const withShares = base({
      heatInputs: { approxPosts: 5400, uniqueAuthors: 31, sampleSize: 44, top10AuthorShare: 0.35, newAccountShare: 0.1, repeatedTextShare: 0.05, topThreadShare: 0.2, sustained: false },
      yesArguments: ['a'], noArguments: ['b', 'c'], neutralPosts: 4, irrelevantPosts: 2,
      citations: [{ url: 'https://x.com/a/status/1', title: null, kind: 'x' }, { url: 'https://x.com/b/status/2', title: null, kind: 'x' }],
    });
    const h = harness({ scans: { markets: scan('markets', [withShares], [{ url: 'https://x.com/a/status/1' }]) } });
    await runXIntents(h.deps);
    const row = h.inserted[0];
    const x = { ...row, id: 'd1', status: 'draft', peakHeat: row.heat, activityState: 'active', lastObservedAt: null, lastVerifiedAt: null,
      lastVerifyFailedAt: null, heatHistory: [], createdAt: NOW.toISOString(), decidedAt: null, publishedMarketId: null, error: null } as XIntent;
    const d = draftFromStored(x)!;
    expect(d.candidate.heatInputs).toEqual(withShares.heatInputs);
    expect(row.evidence?.groundedPostIds).toEqual(['1']);
    const again = scoreQuality({
      candidate: d.candidate, heat: d.heat, venue: d.venue, venueSearchComplete: d.venueComplete, now: NOW,
      equivalence: row.evidence?.quality?.equivalence ?? null,
      momentum: momentumOf(windowCounts(d.candidate.citations, NOW, new Set(row.evidence?.groundedPostIds))),
    });
    expect(again).toEqual(row.evidence?.quality);
  });
});

describe('enrich pass (pass=enrich)', () => {
  const enrich = (h: ReturnType<typeof harness>, over: Partial<XIntentsJobDeps> = {}) => runXIntents({ ...h.deps, pass: 'enrich', ...over });
  const research = (h: ReturnType<typeof harness>, id: string) => h.mem.byId.get(id)?.evidence?.research;

  it('does nothing unless X_INTENTS_ENRICH_PASS is true', async () => {
    const h = harness({ cfg: { shadow: { enrich: true, shortlist: 3, recheck: false } } });
    const out = await enrich(h);
    expect(out.skipped).toMatch(/X_INTENTS_ENRICH_PASS/);
    expect(h.store.claimResearch).not.toHaveBeenCalled();
    expect(out.grokCalls).toBe(0);
  });

  it.each([
    ['no scan run', null, /no scan run/],
    ['an unfinished scan run', { ...RUN, finishedAt: null }, /has not finished/],
    // Drafts can be approved for 12 hours: research of an older scan's drafts would be wasted.
    ['a scan run older than the review window', { ...RUN, startedAt: '2026-12-04T15:00:00.000Z', finishedAt: '2026-12-04T15:04:00.000Z' }, /more than 12 hours ago: its drafts can no longer be approved/],
    // An earlier UTC day inside the window is researched now (see the midnight tests below); past it, it is not.
    ['a scan run from an earlier UTC day past the review window', { ...RUN, startedAt: '2026-12-04T23:58:00.000Z', finishedAt: '2026-12-05T00:02:00.000Z' }, /more than 12 hours ago/],
  ])('skips with %s and claims nothing', async (_label, run, reason) => {
    const h = harness({ store: { latestRun: vi.fn(async () => run) } });
    const out = await enrich(h);
    expect(out.skipped).toMatch(reason);
    expect(h.store.claimResearch).not.toHaveBeenCalled();
    expect(out.grokCalls).toBe(0);
  });

  it('researches the scan run it is given by id (?run=), not the newest one', async () => {
    const h = harness();
    await enrich(h, { scanRunId: 'run-1' });
    expect(h.store.latestRun).toHaveBeenCalledWith(CHAIN, 'run-1');
    expect(h.store.scanRunDrafts).toHaveBeenCalledWith(CHAIN, RUN);
  });

  it('enriches the scan\'s drafts on that run\'s row: no new run, no scan, no insert', async () => {
    const h = harness();
    const out = await enrich(h);
    expect(out.skipped).toBeUndefined();
    expect(out.runId).toBe('run-1');
    for (const fn of [h.store.startRun, h.store.finishRun, h.store.lastRunStartedAt, h.store.insertIntentDrafts, h.store.expireOldDrafts, h.deps.scanGroup]) {
      expect(fn).not.toHaveBeenCalled();
    }
    // Every attempt takes its slot on the scan's row, against the daily cap, before it is sent.
    expect(h.store.takeGrokSlot).toHaveBeenCalledTimes(out.grokCalls);
    expect(h.store.takeGrokSlot).toHaveBeenCalledWith(CHAIN, 'run-1', 30);
    expect(out.grokCalls).toBeGreaterThan(0);
    expect(out.research).toMatchObject({ scanRunId: 'run-1', eligible: 2, claimed: 2, lostClaims: 0, states: { completed: 2 } });
  });

  it('writes a counter-case only for a draft that has none', async () => {
    const h = harness();
    const out = await enrich(h);
    expect(h.deps.writeCounterCase).toHaveBeenCalledTimes(1);
    expect(vi.mocked(h.deps.writeCounterCase).mock.calls[0][0].topic).toBe('Fed December decision');
    expect(h.store.setCounterCase).toHaveBeenCalledWith(CHAIN, 'd1', 'against Fed December decision', [{ url: 'https://www.bls.gov/x', title: 'BLS', kind: 'web' }]);
    expect(out.counterCases).toBe(1);
    expect(research(h, 'd1')?.completedSteps).toContain('counter_case');
  });

  it('rebuilds each draft from its stored evidence (heat inputs are not zeroed), stores the shadow evidence and releases the lease', async () => {
    const h = harness();
    const out = await enrich(h);
    const debated = vi.mocked(h.deps.shadow!.extractDebate).mock.calls.map((c) => c[0]);
    expect(debated.map((c) => c.topic).sort()).toEqual(['CPI', 'Fed December decision']);
    for (const c of debated) expect(c.heatInputs).toMatchObject({ approxPosts: 20000, uniqueAuthors: 40, sampleSize: 50, sustained: true });
    for (const id of ['d1', 'd2']) {
      expect(h.mem.byId.get(id)?.evidence?.shadow).toMatchObject({ version: 'x-intents-shadow-1', debate: { status: 'done' }, review: { status: 'done' } });
      expect(research(h, id)).toMatchObject({ state: 'completed', claimId: null, claimExpiresAt: null, attempts: 1, scanRunId: 'run-1' });
    }
    expect(out.shadow).toMatchObject({ done: expect.any(Number), failed: 0, refused: 0, skippedForTime: 0 });
  });

  it('a second pass finds nothing left to research and makes no call', async () => {
    const h = harness();
    await enrich(h);
    vi.mocked(h.deps.writeCounterCase).mockClear();
    const again = await enrich(h);
    expect(again.skipped).toMatch(/nothing to research/);
    expect(again.grokCalls).toBe(0);
    expect(h.deps.writeCounterCase).not.toHaveBeenCalled();
  });

  it('a disabled Stage C flag does not use up claims: with every counter-case written, nothing is claimed', async () => {
    const h = harness({
      cfg: { shadow: { enrich: false, shortlist: 3, recheck: false, enrichPass: true } },
      rows: [stored(base(), 'd1', { counterCase: 'argued' }), stored(cpi, 'd2', { counterCase: 'argued' })],
    });
    const out = await enrich(h);
    expect(out.skipped).toMatch(/nothing to research/);
    expect(h.store.claimResearch).not.toHaveBeenCalled();
    expect(research(h, 'd1')).toBeUndefined();
  });

  it('a pass that dies after some paid steps is resumed by a later pass without paying for them again', async () => {
    const h = harness();
    // The first worker dies before it settles: its final writes (which release the lease) never land.
    const save = h.mem.saveResearch.getMockImplementation()!;
    h.store.saveResearch = vi.fn(async (chain, id, claimId, r, shadow) => (r.claimId === null ? true : save(chain, id, claimId, r, shadow)));
    vi.mocked(h.deps.shadow!.reviewDraft).mockImplementation(async () => { throw new Error('worker killed'); });
    await enrich(h);
    expect(research(h, 'd1')).toMatchObject({ state: 'processing', claimId: expect.any(String) });
    expect(research(h, 'd1')?.completedSteps).toEqual(expect.arrayContaining(['counter_case', 'baseline', 'debate', 'source_check']));
    expect(research(h, 'd1')?.completedSteps).not.toContain('review');

    // While the dead worker's lease lasts, no other pass may take the draft.
    const blocked = await enrich({ ...h, deps: { ...h.deps, store: { ...h.store, saveResearch: h.mem.saveResearch } } });
    expect(blocked.skipped).toMatch(/nothing claimed/);

    // After the lease expires, a new pass resumes: only the review runs.
    h.clock.now += CLAIM_TTL_MS + 60_000;
    for (const fn of [h.deps.writeCounterCase, h.deps.shadow!.extractDebate, h.deps.shadow!.checkSource, h.deps.shadow!.sampleBaseline, h.deps.shadow!.reviewDraft]) vi.mocked(fn).mockClear();
    vi.mocked(h.deps.shadow!.reviewDraft).mockImplementation(shadowDeps().reviewDraft);
    const resumed = await enrich({ ...h, deps: { ...h.deps, store: { ...h.store, saveResearch: h.mem.saveResearch } } });
    expect(resumed.research).toMatchObject({ claimed: 2, states: { completed: 2 } });
    for (const fn of [h.deps.writeCounterCase, h.deps.shadow!.extractDebate, h.deps.shadow!.checkSource, h.deps.shadow!.sampleBaseline]) expect(fn).not.toHaveBeenCalled();
    expect(h.deps.shadow!.reviewDraft).toHaveBeenCalledTimes(2);
    // The resumed evidence keeps the earlier passes' debate and source check.
    expect(h.mem.byId.get('d1')?.evidence?.shadow).toMatchObject({ debate: { status: 'done' }, review: { status: 'done' } });
  });

  it('a draft whose passes are killed every time is not taken over for ever: after five leases it is shown as abandoned', async () => {
    const h = harness({ rows: [stored(base(), 'd1', { counterCase: 'argued' })] });
    // Every pass dies after the debate: its checkpoint lands, nothing after it does.
    const save = h.mem.saveResearch.getMockImplementation()!;
    h.store.saveResearch = vi.fn(async (chain, id, claimId, r, shadow) => (r.claimId === null ? true : save(chain, id, claimId, r, shadow)));
    vi.mocked(h.deps.shadow!.checkSource).mockImplementation(async () => { throw new Error('worker killed'); });
    for (let k = 0; k < MAX_CLAIMS; k++) {
      await enrich(h);
      h.clock.now += CLAIM_TTL_MS + 60_000;
    }
    expect(research(h, 'd1')).toMatchObject({ state: expect.stringMatching(/^(claimed|processing)$/), claims: MAX_CLAIMS, attempts: 0 });
    // The debate was paid once: later passes reused its checkpoint.
    expect(h.deps.shadow!.extractDebate).toHaveBeenCalledTimes(1);
    vi.mocked(h.deps.shadow!.checkSource).mockClear();
    const out = await enrich(h);
    expect(h.deps.shadow!.checkSource).not.toHaveBeenCalled();
    expect(out.research?.notClaimed).toEqual([{ id: 'd1', reason: expect.stringMatching(/^abandoned: 5 leases expired/) }]);
  });

  it('a stale worker whose lease was taken over cannot overwrite the newer results', async () => {
    const h = harness();
    await enrich(h);
    const newer = research(h, 'd1')!;
    // A worker still holding an old claim id writes nothing.
    expect(await h.mem.saveResearch(CHAIN, 'd1', 'old-claim', { ...newer, state: 'pending' })).toBe(false);
    expect(research(h, 'd1')?.state).toBe('completed');
  });

  it('two overlapping passes never research the same draft twice', async () => {
    const h = harness();
    const [a, b] = await Promise.all([enrich(h), enrich(h)]);
    expect((a.research?.claimed ?? 0) + (b.research?.claimed ?? 0)).toBe(2);
    expect(h.deps.shadow!.extractDebate).toHaveBeenCalledTimes(2);
    expect(h.deps.writeCounterCase).toHaveBeenCalledTimes(1);
  });

  it('a failed step is retried by a later pass once it is due, and after three passes stops for good', async () => {
    const h = harness({ rows: [stored(base(), 'd1', { counterCase: 'argued' })] });
    vi.mocked(h.deps.shadow!.checkSource).mockImplementation(async (_c, ctl) => ((await attempt(ctl)) ? { ok: false as const, error: 'Invalid JSON' } : { ok: false as const, error: 'x' }));
    await enrich(h);
    expect(research(h, 'd1')).toMatchObject({ state: 'retryable_failure', attempts: 1, nextEligibleAt: expect.any(String) });
    // Not yet due: not claimed.
    const early = await enrich(h);
    expect(early.skipped).toMatch(/nothing claimed/);
    expect(early.research?.notClaimed[0].reason).toMatch(/retryable_failure until/);
    for (let k = 0; k < 2; k++) {
      h.clock.now += 16 * 60_000;
      vi.mocked(h.deps.shadow!.extractDebate).mockClear();
      await enrich(h);
      // Only the failed step runs again; the finished ones are reused.
      expect(h.deps.shadow!.extractDebate).not.toHaveBeenCalled();
    }
    expect(research(h, 'd1')).toMatchObject({ state: 'permanent_failure', attempts: 3 });
    expect(research(h, 'd1')?.failedSteps.filter((f) => f.step === 'source_check')).toHaveLength(3);
    h.clock.now += 16 * 60_000;
    expect((await enrich(h)).skipped).toMatch(/nothing to research|nothing claimed/);
  });

  it('an attempt whose call slot cannot be taken is not sent', async () => {
    const h = harness({ store: { takeGrokSlot: vi.fn(async () => false) } });
    const out = await enrich(h);
    expect(out.grokCalls).toBe(0);
    expect(h.store.setCounterCase).not.toHaveBeenCalled();
    expect(out.attempts?.refusedCap).toBeGreaterThan(0);
    // Nothing was sent, so nothing counts toward the three attempts; the draft waits for a later pass.
    expect(research(h, 'd1')).toMatchObject({ attempts: 0, state: 'deferred_budget' });
  });

  describe('budget', () => {
    type Budget = NonNullable<XIntentsJobDeps['budget']>;
    type Plan = Awaited<ReturnType<Budget['plan']>>;
    const plan = (over: Partial<Plan> = {}): Plan => ({
      enforce: true, mode: 'normal', limiting: 'X Intents daily budget', remaining: 1, allowanceUsd: 0.6, notes: [],
      policy: { paidAllowed: true, scanGroups: ['markets', 'world', 'trending'], maxCounterCases: null, backfill: true },
      scanEstimateUsd: 2, counterEstimateUsd: 0.25,
      estimates: { 'x-intents.debate': 0.3, 'x-intents.source-check': 0.05, 'x-intents.review': 0.05, 'x-intents.baseline': 0.3 },
      ...over,
    } as Plan);
    const budget = (p: Plan, over: Partial<Budget> = {}) => ({
      plan: vi.fn(async () => p),
      reserve: vi.fn(async () => 'h'),
      release: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
      reporter: vi.fn(() => async () => undefined),
      ...over,
    });

    it('claims only what the allowance covers and holds no more than the plan allows', async () => {
      const h = harness();
      const b = budget(plan());
      const out = await enrich(h, { budget: b });
      expect(b.plan).toHaveBeenCalledWith(24, NOW);
      // The counter-case comes first; Stage C steps take only what is left of the $0.60.
      expect(h.store.setCounterCase).toHaveBeenCalled();
      expect(out.budget!.heldUsd).toBeLessThanOrEqual(0.6 + 1e-9);
      expect(out.research!.notClaimed.length + out.research!.claimed).toBe(2);
    });

    it('a scan and its enrich passes share one cycle limit (X_INTENTS_MAX_COST_PER_RUN_USD)', async () => {
      const h = harness();
      const b = budget(plan({ allowanceUsd: 5, cycleCapUsd: 1 }), { cycleSpend: vi.fn(async () => 0.9) });
      const out = await enrich(h, { budget: b });
      expect(b.cycleSpend).toHaveBeenCalledWith('run-1');
      expect(out.budget?.cycle).toEqual({ spentUsd: 0.9, capUsd: 1 });
      expect(out.budget!.heldUsd).toBeLessThanOrEqual(0.1 + 1e-9);
    });

    it('plans each draft\'s most useful affordable steps within its per-candidate cap', async () => {
      const h = harness({ rows: [stored(base(), 'd1')] });
      const out = await enrich(h, { budget: budget(plan({ allowanceUsd: 5, maxPerCandidateUsd: 0.3 })) });
      // $0.30: the counter-case ($0.25) and the source check ($0.05); the debate, review and baseline wait.
      expect(h.deps.writeCounterCase).toHaveBeenCalledTimes(1);
      expect(h.deps.shadow!.checkSource).toHaveBeenCalledTimes(1);
      expect(h.deps.shadow!.extractDebate).not.toHaveBeenCalled();
      expect(research(h, 'd1')).toMatchObject({ state: 'deferred_budget' });
      expect(research(h, 'd1')?.deferredSteps.map((d) => d.step).sort()).toEqual(['baseline', 'debate', 'review']);
      expect(out.research?.states).toEqual({ deferred_budget: 1 });
    });

    it('blocked counter-cases no longer stop Stage C: the shadow steps still run', async () => {
      const h = harness({ rows: [stored(base(), 'd1')] });
      await enrich(h, { budget: budget(plan({ allowanceUsd: 5, policy: { paidAllowed: true, scanGroups: ['markets'], maxCounterCases: 0, backfill: false } })) });
      expect(h.deps.writeCounterCase).not.toHaveBeenCalled();
      expect(h.deps.shadow!.extractDebate).toHaveBeenCalledTimes(1);
    });

    it('outside normal mode only counter-cases are researched', async () => {
      const h = harness({ rows: [stored(base(), 'd1')] });
      await enrich(h, { budget: budget(plan({ allowanceUsd: 5, mode: 'efficient' })) });
      expect(h.deps.writeCounterCase).toHaveBeenCalledTimes(1);
      expect(h.deps.shadow!.extractDebate).not.toHaveBeenCalled();
      expect(research(h, 'd1')).toMatchObject({ state: 'completed', completedSteps: ['counter_case'] });
    });

    it('claims nothing when nothing fits, and says why', async () => {
      const h = harness();
      const out = await enrich(h, { budget: budget(plan({ allowanceUsd: 0.01 })) });
      expect(h.store.claimResearch).not.toHaveBeenCalled();
      expect(out.research?.notClaimed.map((n) => n.reason).join(' ')).toMatch(/does not fit/);
      expect(out.grokCalls).toBe(0);
    });

    it('a refused hold gives its call slot back and sends nothing', async () => {
      const h = harness({ rows: [stored(base(), 'd1')] });
      const out = await enrich(h, { budget: budget(plan({ allowanceUsd: 5 }), { reserve: vi.fn(async () => null) }) });
      expect(out.grokCalls).toBe(0);
      expect(h.store.giveBackGrokSlot).toHaveBeenCalledTimes(vi.mocked(h.store.takeGrokSlot).mock.calls.length);
      expect(out.attempts).toMatchObject({ dispatched: 0, refusedBudget: expect.any(Number) });
      // Every slot taken for a refused hold was given back (later calls were refused before taking one).
      expect(out.attempts!.gaveBack).toBe(vi.mocked(h.store.takeGrokSlot).mock.calls.length);
    });

    it('a hold that comes back too late is cancelled and its slot given back: nothing is sent', async () => {
      const h = harness({ rows: [stored(base(), 'd1', { counterCase: 'argued' })] });
      const slow = vi.fn(async () => { h.clock.now += 200_000; return 'h-late'; });
      const b = budget(plan({ allowanceUsd: 5 }), { reserve: slow });
      const out = await enrich(h, { budget: b });
      expect(b.cancel).toHaveBeenCalledWith('h-late');
      expect(out.attempts?.refusedTime).toBeGreaterThan(0);
      expect(out.attempts?.dispatched).toBe(0);
      expect(h.store.giveBackGrokSlot).toHaveBeenCalled();
    });

    it('a bill over its estimate is taken off what the pass may still hold', async () => {
      const h = harness({ rows: [stored(base(), 'd1', { counterCase: 'argued' })] });
      const event = { outcome: 'ok' as const, status: 200, usage: { cost_in_usd_ticks: 9_000_000_000 }, responseId: 'r', model: 'm', keySlot: 'main' as const, durationMs: 1, error: null };
      // Every attempt reports its usage: the first bill ($0.90) is far over its estimate.
      const sd = shadowDeps();
      sd.sampleBaseline = vi.fn(async (topics, ctl) => {
        const permit = await ctl.beforeAttempt!({ keySlot: 'main' });
        if (!permit.ok) return { ok: false as const, error: 'refused' };
        await permit.onUsage?.(event);
        return { ok: true as const, posts: new Map<number, { url: string }[]>(topics.map((_t: unknown, i: number) => [i, []])), model: 'm' };
      });
      const out = await enrich({ ...h, deps: { ...h.deps, shadow: sd } }, { shadow: sd, budget: budget(plan({ allowanceUsd: 0.75 })) });
      expect(out.budget?.overrunUsd).toBeCloseTo(0.6, 5);
      // Little is left after the overrun: later steps are refused.
      expect(out.attempts?.refusedBudget).toBeGreaterThan(0);
    });

    it('makes no paid call when the plan allows none', async () => {
      const h = harness();
      const out = await enrich(h, { budget: budget(plan({ mode: 'exhausted', policy: { paidAllowed: false, scanGroups: [], maxCounterCases: 0, backfill: false } })) });
      expect(out.skipped).toMatch(/no paid X Intents call/);
      expect(h.store.claimResearch).not.toHaveBeenCalled();
    });
  });
});

describe('attempt deadlines (independent audit, phase 6)', () => {
  it('record-only (budget not enforced): a slot that comes back too late is given back and nothing is sent', async () => {
    const h = harness({ cfg: { qualityShadow: false, shadow: undefined } });
    // The slot is taken under the chain lock; here the lock waits 200 s.
    h.store.takeGrokSlot = vi.fn(async () => { h.clock.now += 200_000; return true; });
    const out = await runXIntents(h.deps);
    expect(out.grokCalls).toBe(0);
    expect(out.attempts).toMatchObject({ dispatched: 0, refusedTime: expect.any(Number) });
    expect(h.store.giveBackGrokSlot).toHaveBeenCalledTimes(vi.mocked(h.store.takeGrokSlot).mock.calls.length);
  });

  it('a retry that would start within a minute of its deadline is refused before it takes a slot', async () => {
    const h = harness({ cfg: { qualityShadow: false, shadow: undefined } });
    h.deps.scanGroup = vi.fn(async (group: IntentGroup, ctl?: GrokCallControl) => {
      await attempt(ctl);
      if (group === 'markets') {
        h.clock.now += 150_000; // the first attempt timed out late
        const retry = await ctl!.beforeAttempt!({ keySlot: 'backup' });
        expect(retry).toMatchObject({ ok: false, reason: expect.stringMatching(/before this call's deadline/) });
      }
      return scan(group, group === 'markets' ? [base()] : []);
    });
    const out = await runXIntents(h.deps);
    expect(out.attempts?.refusedTime).toBe(1);
    // Three scans went out; the refused retry took no slot.
    expect(vi.mocked(h.store.takeGrokSlot).mock.calls.length).toBe(out.attempts!.dispatched);
  });
});

describe('concurrent attempts share one allowance (independent audit follow-up: gate race)', () => {
  type Budget = NonNullable<XIntentsJobDeps['budget']>;
  type Plan = Awaited<ReturnType<Budget['plan']>>;
  const plan = (over: Partial<Plan> = {}): Plan => ({
    enforce: true, mode: 'normal', limiting: 'X Intents daily budget', remaining: 1, allowanceUsd: 0.35, notes: [],
    policy: { paidAllowed: true, scanGroups: ['markets', 'world', 'trending'], maxCounterCases: null, backfill: true },
    scanEstimateUsd: 2, counterEstimateUsd: 0.25,
    estimates: { 'x-intents.debate': 0.3, 'x-intents.source-check': 0.05, 'x-intents.review': 0.05, 'x-intents.baseline': 0.3 },
    ...over,
  } as Plan);
  const holds: number[] = [];
  const budget = (p: Plan) => ({
    plan: vi.fn(async () => p),
    reserve: vi.fn(async (_f: string, est: number): Promise<string | null> => { holds.push(est); return `h${holds.length}`; }),
    release: vi.fn(async () => undefined),
    cancel: vi.fn(async () => undefined),
    reporter: vi.fn(() => async () => undefined),
  });
  /** Slot store that keeps every caller waiting until `n` are waiting (or 20 ms pass): attempts in flight together. */
  const barrier = (n: number) => {
    const waiting: (() => void)[] = [];
    return vi.fn(async () => {
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (waiting.length >= n) waiting.splice(0).forEach((r) => r());
        else setTimeout(() => waiting.splice(0).forEach((r) => r()), 20);
      });
      return true;
    });
  };
  /**
   * The source check fails its first attempt and retries; the debate's first attempt reaches the gate at the same
   * moment as that retry. Only $0.30 is left by then: one of the two must be refused.
   */
  const racing = () => {
    const sd = shadowDeps();
    let firstDone!: () => void;
    const sourceFirst = new Promise<void>((r) => { firstDone = r; });
    sd.checkSource = vi.fn(async (_c, ctl) => {
      const one = await ctl.beforeAttempt!({ keySlot: 'main' });
      if (one.ok) await one.settle?.();
      firstDone();
      const two = await ctl.beforeAttempt!({ keySlot: 'main' });
      if (!two.ok) return { ok: false as const, error: two.reason };
      await two.settle?.();
      return { ok: true as const, check: null, skipped: 'test' };
    });
    sd.extractDebate = vi.fn(async (_c, ctl) => {
      await sourceFirst;
      const p = await ctl.beforeAttempt!({ keySlot: 'main' });
      if (!p.ok) return { ok: false as const, error: p.reason };
      await p.settle?.();
      return { ok: true as const, debate: extraction as never, model: 'grok-test', apiCitations: [] };
    });
    return sd;
  };

  it('a pass allowance: a retry and another step in flight together never hold more than the allowance', async () => {
    holds.length = 0;
    const h = harness({ rows: [stored(base(), 'd1', { counterCase: 'argued' })], store: { takeGrokSlot: barrier(2) } });
    const sd = racing();
    const out = await runXIntents({ ...h.deps, pass: 'enrich', shadow: sd, budget: budget(plan()) });
    expect(holds.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(0.35 + 1e-9);
    expect(out.budget!.heldUsd).toBeLessThanOrEqual(0.35 + 1e-9);
    expect(out.attempts!.refusedBudget).toBe(1);
  });

  it('a per-candidate cap: the same race cannot pass the candidate\'s cap', async () => {
    holds.length = 0;
    const h = harness({ rows: [stored(base(), 'd1', { counterCase: 'argued' })], store: { takeGrokSlot: barrier(2) } });
    const out = await runXIntents({ ...h.deps, pass: 'enrich', shadow: racing(), budget: budget(plan({ allowanceUsd: 10, maxPerCandidateUsd: 0.35 })) });
    expect(holds.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(0.35 + 1e-9);
    expect(out.attempts!.refusedBudget).toBe(1);
  });

  it('a refused hold gives its share back: a later attempt can still use it', async () => {
    holds.length = 0;
    const h = harness({ rows: [stored(base(), 'd1', { counterCase: 'argued' })] });
    const b = budget(plan({ allowanceUsd: 0.35 }));
    let first = true;
    b.reserve = vi.fn(async (_f: string, est: number) => {
      if (first) { first = false; return null; }
      holds.push(est);
      return `h${holds.length}`;
    });
    const out = await runXIntents({ ...h.deps, pass: 'enrich', budget: b });
    // The first hold (refused by the store) took nothing: the remaining planned step still got its hold.
    expect(holds.length).toBeGreaterThan(0);
    expect(out.attempts!.dispatched).toBe(holds.length);
  });
});

describe('research deferred across UTC midnight is picked up the next day (independent audit follow-up)', () => {
  const YESTERDAY_RUN = { id: 'run-y', startedAt: '2026-12-04T23:50:00.000Z', finishedAt: '2026-12-04T23:54:00.000Z' };
  const AFTER_MIDNIGHT = Date.parse('2026-12-05T00:30:00.000Z');
  /** A draft of yesterday's late scan whose debate was deferred for time, with its counter-case and source check done. */
  const deferredRow = (id = 'd1', over: Partial<XIntent> = {}) => {
    const row = stored(base(), id, { createdAt: '2026-12-04T23:53:00.000Z', counterCase: 'argued', ...over });
    row.evidence = {
      ...row.evidence!, scanRunId: 'run-y',
      research: {
        ...newResearch('run-y', '2026-12-04T23:55:00.000Z'), state: 'deferred_time', runId: 'pass-1', claims: 1,
        completedSteps: ['counter_case', 'source_check'], deferredSteps: [{ step: 'debate', reason: 'no time left in this pass' }],
        cost: { attempts: 2, billedUsd: 0.31, estimatedUsd: 0, reservedUsd: 0, unknownAttempts: 0 },
        results: { source_check: { status: 'done', value: null } },
      },
    };
    return row;
  };
  const midnight = (over: Parameters<typeof harness>[0] = {}) => {
    const h = harness({ rows: [deferredRow()], ...over, store: { latestRun: vi.fn(async () => YESTERDAY_RUN), openDayRow: vi.fn(async () => true), ...over.store } });
    h.clock.now = AFTER_MIDNIGHT;
    return h;
  };
  const research = (h: ReturnType<typeof harness>, id: string) => h.mem.byId.get(id)?.evidence?.research;

  it('researches yesterday\'s deferred draft, keeps its scan run and finished steps, and counts the calls on today', async () => {
    const h = midnight();
    const out = await runXIntents({ ...h.deps, pass: 'enrich' });
    expect(out.skipped).toBeUndefined();
    // Today's calls go on today's day row, never on yesterday's scan row.
    expect(h.store.openDayRow).toHaveBeenCalledWith(CHAIN, '2026-12-05');
    for (const [, slotRow] of vi.mocked(h.store.takeGrokSlot).mock.calls) expect(slotRow).toBe(`day:${CHAIN}:2026-12-05`);
    expect(h.deps.shadow!.checkSource).not.toHaveBeenCalled();
    expect(h.deps.writeCounterCase).not.toHaveBeenCalled();
    const r = research(h, 'd1')!;
    expect(r.scanRunId).toBe('run-y');
    expect(r.completedSteps).toEqual(expect.arrayContaining(['counter_case', 'source_check', 'debate']));
    // The cost carried over from yesterday is kept and added to.
    expect(r.cost.billedUsd).toBeCloseTo(0.31, 6);
    expect(r.cost.attempts).toBeGreaterThanOrEqual(2);
  });

  it('money holds stay on the scan run id (its cycle), whatever day they are taken', async () => {
    const h = midnight();
    const reserve = vi.fn(async () => 'h');
    await runXIntents({ ...h.deps, pass: 'enrich', budget: {
      plan: vi.fn(async () => ({
        enforce: true, mode: 'normal' as const, limiting: null, remaining: 1, allowanceUsd: 5, notes: [],
        policy: { paidAllowed: true, scanGroups: ['markets' as const], maxCounterCases: null, backfill: true }, scanEstimateUsd: 2, counterEstimateUsd: 0.25,
        estimates: { 'x-intents.debate': 0.3, 'x-intents.source-check': 0.05, 'x-intents.review': 0.05, 'x-intents.baseline': 0.3 },
      })),
      reserve, release: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined), reporter: vi.fn(() => async () => undefined),
    } });
    expect(reserve).toHaveBeenCalled();
    for (const c of reserve.mock.calls as unknown[][]) expect(c[2]).toBe('run-y');
  });

  it('a month rollover works the same: the calls count on the new month\'s first day', async () => {
    const h = harness({ rows: [deferredRow('d1', { createdAt: '2026-11-30T23:52:00.000Z' })], store: {
      latestRun: vi.fn(async () => ({ id: 'run-y', startedAt: '2026-11-30T23:50:00.000Z', finishedAt: '2026-11-30T23:55:00.000Z' })),
      openDayRow: vi.fn(async () => true),
    } });
    h.clock.now = Date.parse('2026-12-01T00:20:00.000Z');
    const out = await runXIntents({ ...h.deps, pass: 'enrich' });
    expect(out.skipped).toBeUndefined();
    expect(h.store.openDayRow).toHaveBeenCalledWith(CHAIN, '2026-12-01');
  });

  it('a store that cannot open a day row keeps the old explicit deferral', async () => {
    const h = midnight({ store: { openDayRow: undefined } });
    const out = await runXIntents({ ...h.deps, pass: 'enrich' });
    expect(out.skipped).toMatch(/^deferred: scan run run-y started on 2026-12-04/);
    expect(h.store.claimResearch).not.toHaveBeenCalled();
  });

  it('a newer scan with nothing left does not hide an older scan\'s unfinished research', async () => {
    const NEW_RUN = { id: 'run-n', startedAt: '2026-12-05T00:10:00.000Z', finishedAt: '2026-12-05T00:14:00.000Z' };
    const doneRow = stored(base({ topic: 'Done' }), 'n1', { createdAt: '2026-12-05T00:12:00.000Z', status: 'approved', decidedAt: '2026-12-05T00:20:00.000Z' });
    const h = midnight({ rows: [deferredRow(), doneRow] });
    h.store.recentRuns = vi.fn(async () => [NEW_RUN, YESTERDAY_RUN]);
    h.store.latestRun = vi.fn(async (_c: number, id?: string | null) => (id === 'run-n' ? NEW_RUN : id === 'run-y' ? YESTERDAY_RUN : NEW_RUN));
    h.store.scanRunDrafts = vi.fn(async (_c: number, run: { id: string }) => [...h.mem.byId.values()]
      .filter((r) => (run.id === 'run-n' ? r.id === 'n1' : r.id === 'd1')).map((r) => structuredClone(r)));
    const out = await runXIntents({ ...h.deps, pass: 'enrich' });
    expect(out.skipped).toBeUndefined();
    expect(out.research?.scanRunId).toBe('run-y');
    expect(research(h, 'd1')?.completedSteps).toContain('debate');
  });

  it('never researches a draft past its 12-hour review window, a decided draft, or one outside the outcome window', async () => {
    const old = deferredRow('old', { createdAt: '2026-12-04T12:00:00.000Z', topic: 'Old', question: 'Will the ECB raise rates on December 17, 2026?' });
    const decided = deferredRow('dec', { status: 'rejected', decidedAt: '2026-12-04T23:59:00.000Z', topic: 'Decided', question: 'Will the BoE raise rates on December 17, 2026?' });
    // Still wanting its counter-case (Stage C would not shortlist it: its quality score rejects the short horizon).
    const closing = deferredRow('cls', { topic: 'Closing', question: 'Will the BoJ raise rates on December 5, 2026?', counterCase: null });
    closing.evidence!.research = { ...closing.evidence!.research!, completedSteps: [] };
    closing.deadline = '2026-12-05';
    const h = midnight({ rows: [old, decided] });
    const out = await runXIntents({ ...h.deps, pass: 'enrich' });
    expect(h.store.claimResearch).not.toHaveBeenCalled();
    expect(out.grokCalls).toBe(0);
    const h2 = midnight({ rows: [closing] });
    const out2 = await runXIntents({ ...h2.deps, pass: 'enrich' });
    expect(h2.store.claimResearch).not.toHaveBeenCalled();
    expect(out2.grokCalls).toBe(0);
    expect(out2.research?.notClaimed.find((n) => n.id === 'cls')?.reason).toMatch(/outside the outcome window/);
  });

  it('a lease that expired before midnight is taken over; completed steps are not paid again', async () => {
    const row = deferredRow();
    row.evidence!.research = { ...row.evidence!.research!, state: 'processing', claimId: 'dead', claimExpiresAt: '2026-12-04T23:59:00.000Z' };
    const h = midnight({ rows: [row] });
    await runXIntents({ ...h.deps, pass: 'enrich' });
    expect(h.deps.shadow!.checkSource).not.toHaveBeenCalled();
    expect(research(h, 'd1')?.completedSteps).toContain('debate');
    expect(research(h, 'd1')?.claims).toBe(2);
  });

  it('with the budget exhausted after midnight nothing is claimed and the deferred state stays as it was', async () => {
    const h = midnight();
    const out = await runXIntents({ ...h.deps, pass: 'enrich', budget: {
      plan: vi.fn(async () => ({
        enforce: true, mode: 'exhausted' as const, limiting: 'X Intents daily budget', remaining: 0, allowanceUsd: 0, notes: [],
        policy: { paidAllowed: false, scanGroups: [], maxCounterCases: 0, backfill: false }, scanEstimateUsd: 2, counterEstimateUsd: 0.25,
      })),
      reserve: vi.fn(async () => 'h'), release: vi.fn(async () => undefined), reporter: vi.fn(() => async () => undefined),
    } });
    expect(out.skipped).toMatch(/no paid X Intents call/);
    expect(research(h, 'd1')?.state).toBe('deferred_time');
  });

  it('two passes after midnight at once research the draft once', async () => {
    const h = midnight();
    await Promise.all([runXIntents({ ...h.deps, pass: 'enrich' }), runXIntents({ ...h.deps, pass: 'enrich' })]);
    expect(h.deps.shadow!.extractDebate).toHaveBeenCalledTimes(1);
  });
});
