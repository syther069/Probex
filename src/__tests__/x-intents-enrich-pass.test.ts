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

function harness(over: { store?: Partial<Store>; cfg?: Partial<XIntentsJobDeps['config']>; claimed?: XIntent[]; scans?: Partial<Record<IntentGroup, ScanResult>> } = {}) {
  const inserted: NewIntentDraft[] = [];
  const store: Store = {
    lastRunStartedAt: vi.fn(async () => null),
    grokCallsToday: vi.fn(async () => 3),
    startRun: vi.fn(async () => 'run-new'),
    finishRun: vi.fn(async () => undefined),
    recordGrokAttempt: vi.fn(async () => true),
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
    setCounterCase: vi.fn(async () => true),
    latestRun: vi.fn(async () => RUN),
    claimDraftsForEnrich: vi.fn(async () => over.claimed ?? [stored(base(), 'd1'), stored(cpi, 'd2', { counterCase: 'already argued' })]),
    addGrokAttempt: vi.fn(async () => true),
    setShadowEvidence: vi.fn(async () => true),
    ...over.store,
  };
  const scans = { markets: scan('markets', [base()]), world: scan('world', []), trending: scan('trending', []), ...over.scans };
  const deps: XIntentsJobDeps = {
    chainId: CHAIN,
    network: 'testnet',
    now: () => NOW,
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
  return { deps, store, inserted };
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
    expect(h.inserted[0].evidence).toMatchObject({ venueSearchComplete: true, groundedPostIds: ['1'] });
    expect(h.store.claimDraftsForEnrich).not.toHaveBeenCalled();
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
  const enrich = (h: ReturnType<typeof harness>) => runXIntents({ ...h.deps, pass: 'enrich' });

  it('does nothing unless X_INTENTS_ENRICH_PASS is true', async () => {
    const h = harness({ cfg: { shadow: { enrich: true, shortlist: 3, recheck: false } } });
    const out = await enrich(h);
    expect(out.skipped).toMatch(/X_INTENTS_ENRICH_PASS/);
    expect(h.store.claimDraftsForEnrich).not.toHaveBeenCalled();
    expect(out.grokCalls).toBe(0);
  });

  it.each([
    ['no scan run', null, /no scan run/],
    ['an unfinished scan run', { ...RUN, finishedAt: null }, /has not finished/],
    ['a scan run older than the interval', { ...RUN, startedAt: '2026-12-04T15:00:00.000Z', finishedAt: '2026-12-04T15:04:00.000Z' }, /more than 24 hours ago/],
    ['a scan run from an earlier UTC day', { ...RUN, startedAt: '2026-12-04T23:58:00.000Z', finishedAt: '2026-12-05T00:02:00.000Z' }, /earlier UTC day/],
  ])('skips with %s and claims nothing', async (_label, run, reason) => {
    const h = harness({ store: { latestRun: vi.fn(async () => run) } });
    const out = await enrich(h);
    expect(out.skipped).toMatch(reason);
    expect(h.store.claimDraftsForEnrich).not.toHaveBeenCalled();
    expect(out.grokCalls).toBe(0);
  });

  it('enriches the last scan\'s drafts on that run\'s row: no new run, no scan, no insert', async () => {
    const h = harness();
    const out = await enrich(h);
    expect(out.skipped).toBeUndefined();
    expect(out.runId).toBe('run-1');
    expect(h.store.claimDraftsForEnrich).toHaveBeenCalledWith(CHAIN, RUN, NOW.toISOString());
    for (const fn of [h.store.startRun, h.store.finishRun, h.store.lastRunStartedAt, h.store.insertIntentDrafts, h.store.expireOldDrafts, h.store.recordGrokAttempt, h.deps.scanGroup]) {
      expect(fn).not.toHaveBeenCalled();
    }
    // Every attempt is counted on the scan's row, one at a time, before it is sent.
    expect(h.store.addGrokAttempt).toHaveBeenCalledTimes(out.grokCalls);
    expect(h.store.addGrokAttempt).toHaveBeenCalledWith(CHAIN, 'run-1');
    expect(out.grokCalls).toBeGreaterThan(0);
  });

  it('writes a counter-case only for a draft that has none', async () => {
    const h = harness();
    const out = await enrich(h);
    expect(h.deps.writeCounterCase).toHaveBeenCalledTimes(1);
    expect(vi.mocked(h.deps.writeCounterCase).mock.calls[0][0].topic).toBe('Fed December decision');
    expect(h.store.setCounterCase).toHaveBeenCalledWith(CHAIN, 'd1', 'against Fed December decision', [{ url: 'https://www.bls.gov/x', title: 'BLS', kind: 'web' }]);
    expect(out.counterCases).toBe(1);
  });

  it('rebuilds each draft from its stored evidence (heat inputs are not zeroed) and stores the shadow evidence', async () => {
    const h = harness();
    const out = await enrich(h);
    const debated = vi.mocked(h.deps.shadow!.extractDebate).mock.calls.map((c) => c[0]);
    expect(debated.map((c) => c.topic).sort()).toEqual(['CPI', 'Fed December decision']);
    for (const c of debated) expect(c.heatInputs).toMatchObject({ approxPosts: 20000, uniqueAuthors: 40, sampleSize: 50, sustained: true });
    expect(h.store.setShadowEvidence).toHaveBeenCalledTimes(2);
    const ids = vi.mocked(h.store.setShadowEvidence!).mock.calls.map((c) => c[1]).sort();
    expect(ids).toEqual(['d1', 'd2']);
    for (const call of vi.mocked(h.store.setShadowEvidence!).mock.calls) {
      expect(call[2]).toMatchObject({ version: 'x-intents-shadow-1', debate: { status: 'done' }, review: { status: 'done' } });
    }
    expect(out.shadow).toMatchObject({ done: expect.any(Number), failed: 0, refused: 0, skippedForTime: 0 });
  });

  it('a second pass finds nothing left to claim and makes no call', async () => {
    const h = harness({ claimed: [] });
    const out = await enrich(h);
    expect(out.skipped).toMatch(/nothing to enrich/);
    expect(out.grokCalls).toBe(0);
    expect(h.deps.writeCounterCase).not.toHaveBeenCalled();
  });

  it('an attempt that cannot be counted on the run row is not sent', async () => {
    const h = harness({ store: { addGrokAttempt: vi.fn(async () => false) } });
    const out = await enrich(h);
    expect(out.grokCalls).toBe(0);
    expect(h.deps.writeCounterCase).toHaveBeenCalled();
    expect(h.store.setCounterCase).not.toHaveBeenCalled();
    expect(out.errors.join(' ')).toMatch(/could not record the Grok attempt/);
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
    const budget = (p: Plan) => ({
      plan: vi.fn(async () => p),
      reserve: vi.fn(async () => 'h'),
      release: vi.fn(async () => undefined),
      reporter: vi.fn(() => async () => undefined),
    });

    it('is not skipped for an allowance below one scan, and holds no more than the plan allows', async () => {
      const h = harness();
      const b = budget(plan());
      const out = await runXIntents({ ...h.deps, pass: 'enrich', budget: b });
      expect(out.skipped).toBeUndefined();
      expect(b.plan).toHaveBeenCalledWith(24, NOW);
      // The counter-case comes first; Stage C calls take only what is left of the $0.60.
      expect(h.store.setCounterCase).toHaveBeenCalled();
      expect(out.budget!.heldUsd).toBeLessThanOrEqual(0.6 + 1e-9);
      expect(out.shadow!.refused).toBeGreaterThan(0);
    });

    it.each([
      ['efficient', { mode: 'efficient' as const }],
      ['counter-cases blocked', { policy: { paidAllowed: true, scanGroups: ['markets'], maxCounterCases: 0, backfill: false } }],
    ])('does not claim the drafts when the budget does not allow Stage C (%s): a later pass can still enrich them', async (_label, over) => {
      const h = harness();
      const out = await runXIntents({ ...h.deps, pass: 'enrich', budget: budget(plan(over as Partial<Plan>)) });
      expect(out.skipped).toMatch(/Stage C/);
      expect(h.store.claimDraftsForEnrich).not.toHaveBeenCalled();
      expect(out.grokCalls).toBe(0);
    });

    it('makes no paid call when the plan allows none', async () => {
      const h = harness();
      const out = await runXIntents({ ...h.deps, pass: 'enrich', budget: budget(plan({ mode: 'exhausted', policy: { paidAllowed: false, scanGroups: [], maxCounterCases: 0, backfill: false } })) });
      expect(out.skipped).toMatch(/no paid X Intents call/);
      expect(h.store.claimDraftsForEnrich).not.toHaveBeenCalled();
    });
  });
});
