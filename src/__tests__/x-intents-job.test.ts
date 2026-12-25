import { describe, expect, it, vi } from 'vitest';
import legacyScan from './fixtures/xai/x-intents-scan-2026-12-05.json';
import liveScan from './fixtures/xai/x-intents-scan-v2-markets-2026-12-05.json';
import { parseScan, type ScanResult } from '@/lib/x-intents-scan';
import {
  assignLadders, jobConfig, passTimes, questionStem, runXIntents, type GrokCallControl, type XIntentsJobDeps,
} from '@/lib/x-intents-job';
import type { IntentGroup, NewIntentDraft, RawIntentCandidate, XIntent } from '@/lib/x-intents-types';
import type { GrokSearchResult } from '@/lib/xai';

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

/** One HTTP attempt through the job's gate, as the xAI client makes it. Refused: no request, and false. */
const attempt = async (ctl?: GrokCallControl): Promise<boolean> => {
  const permit = ctl?.beforeAttempt ? await ctl.beforeAttempt({ keySlot: 'main' }) : null;
  if (permit && !permit.ok) return false;
  await permit?.settle?.();
  return true;
};

const scan = (group: IntentGroup, candidates: RawIntentCandidate[], errors: string[] = []): ScanResult =>
  ({ group, candidates: candidates.map((c) => ({ ...c, group })), errors, model: 'grok-test' });

type Store = XIntentsJobDeps['store'];

function harness(over: { scans?: Partial<Record<IntentGroup, ScanResult | Error>>; store?: Partial<Store>; cfg?: Partial<XIntentsJobDeps['config']> } = {}) {
  const inserted: NewIntentDraft[] = [];
  const store: Store = {
    lastRunStartedAt: vi.fn(async () => null),
    grokCallsToday: vi.fn(async () => 0),
    startRun: vi.fn(async () => 'run-1'),
    finishRun: vi.fn(async () => undefined),
    takeGrokSlot: vi.fn(async () => true),
    giveBackGrokSlot: vi.fn(async () => true),
    expireOldDrafts: vi.fn(async () => 2),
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
    ...over.store,
  };
  const scans = { markets: scan('markets', [base()]), world: scan('world', []), trending: scan('trending', []), ...over.scans };
  let ids = 0;
  const deps: XIntentsJobDeps = {
    chainId: CHAIN,
    network: 'testnet',
    now: () => NOW,
    config: { intervalHours: 4, dailyCallCap: 30, maxPerRun: 8, targetPerRun: 1, blockedElectionCountries: [], ...over.cfg },
    store,
    scanGroup: vi.fn(async (group: IntentGroup, ctl?: GrokCallControl) => {
      // Like the real scanGroup: a refused attempt is reported as an error, never thrown.
      if (!(await attempt(ctl))) return scan(group, [], [`${group}: not attempted`]);
      const s = scans[group];
      if (s instanceof Error) throw s;
      return s;
    }),
    checkVenues: vi.fn(async () => ({ match: null, complete: true })),
    writeCounterCase: vi.fn(async (c: RawIntentCandidate, ctl?: GrokCallControl) => ((await attempt(ctl))
      ? { text: `against ${c.topic}`, citations: [{ url: 'https://www.bls.gov/x', title: 'BLS', kind: 'web' as const }] }
      : null)),
    newId: () => `L${++ids}`,
  };
  return { deps, store, inserted };
}

describe('jobConfig', () => {
  it('reads the env with defaults and bounds', () => {
    expect(jobConfig({})).toEqual({ intervalHours: 4, dailyCallCap: 30, maxPerRun: 10, targetPerRun: 10, qualityShadow: false, blockedElectionCountries: [] });
    expect(jobConfig({
      X_INTENTS_INTERVAL_HOURS: '2', X_INTENTS_DAILY_CALL_CAP: '12', X_INTENTS_MAX_PER_RUN: '3', X_INTENTS_TARGET_PER_RUN: '4',
      X_INTENTS_BLOCKED_ELECTION_COUNTRIES: ' India, , United States ',
    })).toEqual({ intervalHours: 2, dailyCallCap: 12, maxPerRun: 3, targetPerRun: 4, qualityShadow: false, blockedElectionCountries: ['india', 'united states'] });
    expect(jobConfig({ X_INTENTS_INTERVAL_HOURS: 'x', X_INTENTS_DAILY_CALL_CAP: '-1', X_INTENTS_MAX_PER_RUN: '0' }))
      .toEqual({ intervalHours: 4, dailyCallCap: 30, maxPerRun: 10, targetPerRun: 10, qualityShadow: false, blockedElectionCountries: [] });
  });
});

describe('guards', () => {
  it('skips when the last run started within the interval', async () => {
    const { deps, store } = harness({ store: { lastRunStartedAt: vi.fn(async () => '2026-12-05T13:00:00.000Z') } });
    const out = await runXIntents(deps);
    expect(out.skipped).toMatch(/within the last 4 hours/);
    expect(store.startRun).not.toHaveBeenCalled();
    expect(store.grokCallsToday).not.toHaveBeenCalled();
    // The skip path never reaches Grok or the venues.
    expect(deps.scanGroup).not.toHaveBeenCalled();
    expect(deps.writeCounterCase).not.toHaveBeenCalled();
    expect(deps.checkVenues).not.toHaveBeenCalled();
    expect(out.grokCalls).toBe(0);
  });

  it('skips when today\'s calls plus the 3 scans would pass the cap', async () => {
    const { deps } = harness({ store: { grokCallsToday: vi.fn(async () => 28) } });
    const out = await runXIntents(deps);
    expect(out.skipped).toMatch(/daily Grok call cap/);
    expect(deps.scanGroup).not.toHaveBeenCalled();
  });

  it('skips when another run started first (atomic start)', async () => {
    const { deps } = harness({ store: { startRun: vi.fn(async () => null) } });
    expect((await runXIntents(deps)).skipped).toMatch(/another run/);
    expect(deps.scanGroup).not.toHaveBeenCalled();
  });
});

describe('a run', () => {
  it('expires old drafts, scans the 3 groups and stores valid drafts with heat, category, venue and counter-case', async () => {
    const venue = { venue: 'kalshi' as const, url: 'https://kalshi.com/markets/kxfeddecision', title: 'Fed hike?', yesPrice: 0.96 };
    const { deps, store, inserted } = harness();
    deps.checkVenues = vi.fn(async () => ({ match: venue, complete: true }));
    const out = await runXIntents(deps);
    expect(store.expireOldDrafts).toHaveBeenCalledWith(CHAIN);
    expect(deps.scanGroup).toHaveBeenCalledTimes(3);
    expect(store.startRun).toHaveBeenCalledWith(CHAIN, 4);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      chainId: CHAIN, group: 'markets', kind: 'event', category: 'ECONOMICS', ladderId: null, ladderStep: null,
      venue, counterCase: 'against Fed December decision', model: 'grok-test', approxPosts: 20000, xLean: 0.7,
    });
    expect(inserted[0].heat).toBeGreaterThan(0);
    // Discovery and counter-case citations are stored apart (plan 1.4).
    expect(inserted[0].citations.map((c) => c.url)).toEqual(['https://x.com/a/status/1']);
    expect(inserted[0].counterCitations.map((c) => c.url)).toEqual(['https://www.bls.gov/x']);
    expect(inserted[0].evidence).toMatchObject({
      // Evidence version 2 (independent audit, phase 2): settlement terms and scoring inputs are kept with the draft.
      version: 2, scanRunId: 'run-1', completeness: { authorVerification: 'unverified' },
      topic: 'Fed December decision', measurement: 'estimated', sampleSize: 50, uniqueAuthors: 40,
      sampleQuality: 'adequate', xLean: 0.7, xLeanState: 'available', momentum: 'sustained',
      citations: [{ url: 'https://x.com/a/status/1', title: null, kind: 'x' }],
      observationWindow: { from: '2026-12-03T16:00:00.000Z', to: NOW.toISOString() },
    });
    expect(out).toMatchObject({ runId: 'run-1', drafted: 1, stored: 1, grokCalls: 4, expired: 2 });
    expect(out.groups.markets).toEqual({ scanned: 1, valid: 1, stored: 1 });
    expect(store.finishRun).toHaveBeenCalledWith(CHAIN, 'run-1', expect.objectContaining({ grokCalls: 4, drafted: 1 }));
  });

  it('reports callsToday including the calls of this run itself, not only earlier runs', async () => {
    const first = harness();
    const a = await runXIntents(first.deps);
    expect(a.grokCalls).toBe(4);
    expect(a.callsToday).toBe(4);
    const later = harness({ store: { grokCallsToday: vi.fn(async () => 10) } });
    const b = await runXIntents(later.deps);
    expect(b.callsToday).toBe(10 + b.grokCalls);
  });

  it('rejects invalid candidates with reasons, including duplicates of live and same-batch questions', async () => {
    const live = base({ question: 'Will the BLS report CPI above 3 percent for November 2026?', topic: 'CPI' });
    const { deps, inserted } = harness({
      scans: {
        markets: scan('markets', [base(), base(), base({ question: 'Will OPM report a shutdown on 2026-12-12?', sourceUrl: 'https://x.com/opm' }), live]),
      },
      store: { liveIntentQuestions: vi.fn(async () => [live.question.toLowerCase()]) },
    });
    const out = await runXIntents(deps);
    expect(inserted).toHaveLength(1);
    expect(out.rejected).toHaveLength(3);
    expect(out.rejected.map((r) => r.reasons.join('; ')).join(' | ')).toMatch(/duplicate of a live intent.*not on the official-source allowlist.*duplicate of a live intent/s);
    expect(out.groups.markets).toEqual({ scanned: 4, valid: 1, stored: 1 });
  });

  it('keeps going when one group fails, and reports the error', async () => {
    const { deps, inserted } = harness({ scans: { world: new Error('xAI 503') } });
    const out = await runXIntents(deps);
    expect(inserted).toHaveLength(1);
    expect(out.errors.join(' ')).toMatch(/world.*503/);
  });

  it('never fails the run on a venue error, and notes an incomplete venue search', async () => {
    const { deps, inserted } = harness();
    deps.checkVenues = vi.fn(async () => { throw new Error('boom'); });
    const out = await runXIntents(deps);
    expect(inserted[0].venue).toBeNull();
    expect(out.errors.join(' ')).toMatch(/venue/);
    const second = harness();
    second.deps.checkVenues = vi.fn(async () => ({ match: null, complete: false }));
    expect((await runXIntents(second.deps)).errors.join(' ')).toMatch(/venue search incomplete/);
  });

  it('writes counter-cases only for the top drafts by heat, coordinated last, within the call cap', async () => {
    const hot = (topic: string, posts: number, over: Partial<RawIntentCandidate> = {}) =>
      base({ topic, question: `Will the Federal Reserve publish the ${topic} statement by December 9, 2026?`, heatInputs: { ...base().heatInputs, approxPosts: posts }, ...over });
    const coordinated = hot('coordinated', 150000, { heatInputs: { ...base().heatInputs, approxPosts: 150000, top10AuthorShare: 0.9 } });
    const { deps, inserted } = harness({
      scans: { markets: scan('markets', [hot('low', 100), coordinated, hot('high', 100000), hot('mid', 5000)]) },
      cfg: { maxPerRun: 2, dailyCallCap: 30 },
    });
    const out = await runXIntents(deps);
    expect(inserted.map((d) => d.topic)).toEqual(['high', 'mid', 'low', 'coordinated']);
    expect(inserted[3].heatFlags).toContain('coordinated');
    expect(inserted.map((d) => d.counterCase !== null)).toEqual([true, true, false, false]);
    expect(out.grokCalls).toBe(5);

    const capped = harness({ scans: { markets: scan('markets', [hot('a', 100), hot('b', 1000)]) }, store: { grokCallsToday: vi.fn(async () => 26) } });
    const cappedOut = await runXIntents(capped.deps);
    expect(capped.deps.writeCounterCase).toHaveBeenCalledTimes(1);
    expect(cappedOut.grokCalls).toBe(4);
  });

  it('counts a failed counter-case call against the cap and stores the draft without one', async () => {
    const { deps, inserted } = harness();
    deps.writeCounterCase = vi.fn(async (_c: RawIntentCandidate, ctl?: GrokCallControl) => { await attempt(ctl); return null; });
    const out = await runXIntents(deps);
    expect(inserted[0].counterCase).toBeNull();
    expect(out.grokCalls).toBe(4);
  });

  it('records the run as finished even when storing fails', async () => {
    const { deps, store } = harness({ store: { insertIntentDrafts: vi.fn(async () => { throw new Error('db down'); }) } });
    await expect(runXIntents(deps)).rejects.toThrow('db down');
    expect(store.finishRun).toHaveBeenCalledWith(CHAIN, 'run-1', expect.objectContaining({ errors: expect.arrayContaining([expect.stringMatching(/db down/)]) }));
  });
});

describe('crash-resistant call accounting (pre-live audit 1.7)', () => {
  it('records each granted attempt in the run row before the request goes out, with the run\'s running count', async () => {
    // Scans run in parallel: each request may go out only after at least as many attempts were recorded as sent.
    let recorded = 0;
    let sent = 0;
    const lateSends: number[] = [];
    const { deps, store } = harness({ store: { takeGrokSlot: vi.fn(async () => { recorded += 1; return true; }) } });
    const realScan = deps.scanGroup;
    deps.scanGroup = vi.fn(async (group: IntentGroup, ctl?: GrokCallControl) => {
      const gate = ctl?.beforeAttempt;
      const wrapped: GrokCallControl = { ...ctl, beforeAttempt: gate && (async (a) => {
        const permit = await gate(a);
        if (permit.ok) { sent += 1; if (recorded < sent) lateSends.push(sent); }
        return permit;
      }) };
      return realScan(group, wrapped);
    });
    const out = await runXIntents(deps);
    expect(store.takeGrokSlot).toHaveBeenCalledTimes(out.grokCalls);
    expect(sent).toBeGreaterThan(0);
    expect(lateSends).toEqual([]);
    // Each slot is taken against the daily cap on this run's row (independent audit, phase 6).
    for (const c of (store.takeGrokSlot as ReturnType<typeof vi.fn>).mock.calls) expect(c).toEqual([CHAIN, 'run-1', 30]);
  });

  it('an attempt that cannot be recorded is not sent: the call is refused and the slot given back', async () => {
    const { deps, store } = harness({ store: { takeGrokSlot: vi.fn(async () => { throw new Error('db down'); }) } });
    const out = await runXIntents(deps);
    expect(out.grokCalls).toBe(0);
    expect(out.errors.join(' ')).toMatch(/could not take a Grok call slot: db down/);
    expect(store.insertIntentDrafts).not.toHaveBeenCalled();
    expect(store.finishRun).toHaveBeenCalledWith(CHAIN, 'run-1', expect.objectContaining({ grokCalls: 0 }));
  });

  it('a run that dies after its calls leaves them counted: the records were written as each call went out', async () => {
    const { deps, store } = harness({ store: { insertIntentDrafts: vi.fn(async () => { throw new Error('killed'); }) } });
    await expect(runXIntents(deps)).rejects.toThrow('killed');
    expect((store.takeGrokSlot as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0);
  });
});

describe('ladders', () => {
  const price = (threshold: number, topic = 'Bitcoin $50k') => base({
    topic, kind: 'price', symbol: 'BTC', threshold, deadlineTime: '2026-12-12T00:00:00Z', deadline: '2026-12-12',
    question: `Will Bitcoin be at or above $${threshold.toLocaleString('en-US')} at 00:00 UTC on December 12, 2026?`,
    rule: `YES if the CoinGecko BTC/USD price at 2026-12-12 00:00 UTC is at or above $${threshold.toLocaleString('en-US')}.`,
  });

  it('groups price levels on one topic, steps by threshold, max 3', () => {
    let n = 0;
    const out = assignLadders([price(55000), price(45000), price(50000), price(60000), price(50000, 'Other')], () => `L${++n}`);
    const ladder = out.items.filter((x) => x.ladderId === 'L1');
    expect(ladder.map((x) => [x.candidate.threshold, x.ladderStep])).toEqual([[45000, 1], [50000, 2], [55000, 3]]);
    expect(out.items.find((x) => x.candidate.topic === 'Other')?.ladderId).toBeNull();
    expect(out.overflow.map((c) => c.threshold)).toEqual([60000]);
  });

  it('stops at two steps on mainnet, where a third market does not fit in the transaction', async () => {
    const scans = { markets: scan('markets', [price(50000), price(45000), price(55000)]) };
    for (const [network, steps] of [['testnet', 3], ['mainnet', 2]] as const) {
      const { deps, inserted } = harness({ scans });
      const result = await runXIntents({ ...deps, network });
      expect(inserted.filter((d) => d.ladderId).length, network).toBe(steps);
      expect(result.rejected.filter((r) => r.reasons.includes('ladder has more than 2 steps')).length, network).toBe(3 - steps);
    }
  });

  it('keeps price levels with different settlement times out of one ladder', () => {
    let n = 0;
    const later = { ...price(50000), deadlineTime: '2026-12-12T16:00:00Z' };
    const sameTime = { ...price(55000), deadlineTime: '2026-12-12T00:00:00.000Z' };
    const out = assignLadders([price(45000), later, sameTime], () => `L${++n}`);
    expect(out.items.filter((x) => x.ladderId === 'L1').map((x) => x.candidate.threshold)).toEqual([45000, 55000]);
    expect(out.items.find((x) => x.candidate === later)?.ladderId).toBeNull();
  });

  it('groups the same question stem with different deadlines, steps by date', () => {
    const shut = (day: number) => base({
      topic: `Shutdown ${day}`, deadline: `2026-12-${day}`, question: `Will OPM report a federal shutdown by December ${day}, 2026?`,
    });
    let n = 0;
    const out = assignLadders([shut(19), shut(12), base()], () => `D${++n}`);
    expect(out.items.filter((x) => x.ladderId === 'D1').map((x) => [x.candidate.deadline, x.ladderStep])).toEqual([['2026-12-12', 1], ['2026-12-19', 2]]);
    expect(out.items.find((x) => x.candidate.topic === 'Fed December decision')?.ladderId).toBeNull();
    expect(questionStem('Will OPM report a federal shutdown by December 12, 2026?')).toBe(questionStem('Will OPM report a federal shutdown by Dec 19 2026?'));
  });

  it('a run stores ladder steps with one ladder id', async () => {
    const { deps, inserted } = harness({ scans: { markets: scan('markets', [price(50000), price(45000)]) } });
    await runXIntents(deps);
    expect(inserted.map((d) => [d.threshold, d.ladderId, d.ladderStep])).toEqual([[45000, 'L1', 1], [50000, 'L1', 2]]);
  });
});

describe('re-score (idea 8, plan 1.5)', () => {
  const live = (id: string, topic: string, question: string, over: Record<string, unknown> = {}) => ({
    id, group: 'markets' as IntentGroup, topic, question, heat: 30, peakHeat: 30, heatFlags: [] as ('spike')[],
    lastObservedAt: new Date(NOW.getTime() - 3_600_000).toISOString(), heatHistory: [], ...over,
  });

  it('records a seen intent as observed now, and an unseen one as awaiting update with its heat kept', async () => {
    const { deps, store } = harness({
      store: {
        liveIntentsForRescore: vi.fn(async () => [
          live('match', 'Fed', 'Will the FOMC statement raise the federal funds target range on December 9?'),
          live('cold', 'GTA 6 PC', 'Will Rockstar announce GTA 6 for PC?', { heat: 51, heatFlags: ['spike'] }),
        ]),
      },
    });
    const out = await runXIntents(deps);
    const observed = (store.recordObservation as ReturnType<typeof vi.fn>).mock.calls;
    expect(observed).toHaveLength(1);
    expect(observed[0][1]).toBe('match');
    expect(observed[0][2].heat).toBeGreaterThan(30);
    expect(observed[0][2]).toMatchObject({ state: 'active', at: NOW.toISOString() });
    expect(observed[0][2].history.at(-1)).toEqual({ at: NOW.toISOString(), heat: observed[0][2].heat });
    // Not re-seen is not the same as cooling or inactive: heat is untouched, the state says it awaits an update.
    expect(store.recordActivityState).toHaveBeenCalledWith(CHAIN, 'cold', 'awaiting_update', null);
    expect(out).toMatchObject({ rescored: 1, unseen: 1, verifyFailed: 0 });
  });

  it('marks an intent stale once no scan has seen it for 24 hours', async () => {
    const { deps, store } = harness({
      store: {
        liveIntentsForRescore: vi.fn(async () => [
          live('old', 'GTA 6 PC', 'Will Rockstar announce GTA 6 for PC?', { lastObservedAt: new Date(NOW.getTime() - 25 * 3_600_000).toISOString() }),
        ]),
      },
    });
    await runXIntents(deps);
    expect(store.recordActivityState).toHaveBeenCalledWith(CHAIN, 'old', 'stale', null);
  });

  it('marks activity unknown, not inactive, when the intent\'s group scan failed', async () => {
    const { deps, store } = harness({
      scans: { world: new Error('xAI 503') },
      store: {
        liveIntentsForRescore: vi.fn(async () => [
          live('w', 'Shutdown', 'Will OPM report offices closed?', { group: 'world' }),
        ]),
      },
    });
    const out = await runXIntents(deps);
    expect(store.recordActivityState).toHaveBeenCalledWith(CHAIN, 'w', 'unknown', NOW.toISOString());
    expect(out).toMatchObject({ verifyFailed: 1, unseen: 0 });
  });
});

describe('re-score when a reply is unusable', () => {
  it('marks activity unknown when the group\'s reply had no usable topics (e.g. unparseable JSON)', async () => {
    const { deps, store } = harness({
      scans: { world: { group: 'world', candidates: [], errors: ['world: no JSON in reply'], model: 'grok-test' } },
      store: {
        liveIntentsForRescore: vi.fn(async () => [{
          id: 'w', group: 'world' as IntentGroup, topic: 'Shutdown', question: 'Will OPM report offices closed?', heat: 30, peakHeat: 30,
          heatFlags: [], lastObservedAt: new Date(NOW.getTime() - 3_600_000).toISOString(), heatHistory: [],
        }]),
      },
    });
    const out = await runXIntents(deps);
    expect(store.recordActivityState).toHaveBeenCalledWith(CHAIN, 'w', 'unknown', NOW.toISOString());
    expect(out).toMatchObject({ verifyFailed: 1, unseen: 0 });
  });
});

describe('draft target per run', () => {
  it('says when a run stored fewer drafts than the target, and makes no extra Grok call to reach it', async () => {
    const { deps } = harness({ cfg: { targetPerRun: 10 } });
    const out = await runXIntents(deps);
    expect(out.stored).toBe(1);
    expect(out.belowTarget).toMatch(/stored 1 of the 10-draft target/);
    expect(out.grokCalls).toBe(4); // 3 scans + 1 counter-case, as without a target
  });

  it('says nothing when the target is met', async () => {
    const { deps } = harness({ cfg: { targetPerRun: 1 } });
    expect((await runXIntents(deps)).belowTarget).toBeUndefined();
  });
});

describe('migration 016 guard', () => {
  it('refuses to run, and makes no Grok call, until migration 016 is applied', async () => {
    const { deps, store } = harness({ store: { xIntentsSchemaReady: vi.fn(async () => false) } });
    const out = await runXIntents(deps);
    expect(out.skipped).toMatch(/migration 016/);
    expect(out.grokCalls).toBe(0);
    expect(store.startRun).not.toHaveBeenCalled();
  });
});

describe('recorded scans end to end', () => {
  const fromFixture = (group: IntentGroup, entry: { text: string; citations: unknown }): ScanResult =>
    ({ group, ...parseScan(group, entry.text), model: 'grok-4.7' });

  it('drafts from the 2026-12-05 scans and explains every rejection', async () => {
    const { deps, inserted } = harness({
      scans: {
        markets: fromFixture('markets', liveScan),
        world: fromFixture('world', legacyScan.geopolitics),
        trending: fromFixture('trending', legacyScan.trending),
      },
    });
    const out = await runXIntents(deps);
    const total = out.groups.markets.scanned + out.groups.world.scanned + out.groups.trending.scanned;
    expect(total).toBe(6 + 5 + 3);
    expect(inserted.length + out.rejected.length).toBe(total);
    expect(inserted.length).toBeGreaterThan(0);
    for (const r of out.rejected) expect(r.reasons.length).toBeGreaterThan(0);
    // NVDA is not a supported price symbol.
    expect(out.rejected.some((r) => /NVDA/.test(r.question) && r.reasons.some((x) => /symbol/.test(x)))).toBe(true);
    for (const d of inserted) expect(['CRYPTO', 'ECONOMICS', 'POLITICS', 'TECHNOLOGY', 'SPORTS', 'CULTURE']).toContain(d.category);
  });
});

describe('time budget and backfill', () => {
  const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((t, i) => base({
    topic: t, question: `Will the Federal Reserve publish the ${t} statement by December 9, 2026?`,
    heatInputs: { ...base().heatInputs, approxPosts: 1000 * (6 - i) },
  }));

  it('starts no counter-case after the time budget, stores the rest with counterCase null (fake clock)', async () => {
    const { deps, inserted, store } = harness({ scans: { markets: scan('markets', six) } });
    let clockMs = NOW.getTime();
    deps.now = () => new Date(clockMs);
    deps.timeBudgetMs = 230_000;
    // Each counter-case sends its request at once; its answer takes 100 s. Four run at a time (CONCURRENCY).
    deps.writeCounterCase = vi.fn(async (c: RawIntentCandidate, ctl?: GrokCallControl) => {
      const ok = await attempt(ctl);
      clockMs += 100_000;
      return ok ? { text: `against ${c.topic}`, citations: [] } : null;
    });
    const out = await runXIntents(deps);
    // Started at 0 s and 100 s. Not at 200 s: that is past LAST_CALL_START_MS (195 s), less than a minute before the
    // 255 s abort would cut the call off (live run 2026-12-14).
    // a to d went out together at 0 s. When a slot frees, the clock is past LAST_CALL_START_MS (195 s): e and f are
    // not started, so the 255 s abort cuts nothing off (live run 2026-12-14).
    expect(deps.writeCounterCase).toHaveBeenCalledTimes(4);
    expect(inserted).toHaveLength(6);
    expect(inserted.filter((d) => d.counterCase !== null).map((d) => d.topic)).toEqual(['a', 'b', 'c', 'd']);
    expect(out).toMatchObject({ counterCases: 4, skippedForTime: 2, grokCalls: 7, backfilled: 0 });
    expect(store.draftsMissingCounterCase).not.toHaveBeenCalled();
  });

  it('gives every Grok call a deadline signal and counts retries toward the daily cap', async () => {
    const { deps } = harness();
    const seen: AbortSignal[] = [];
    deps.scanGroup = vi.fn(async (group: IntentGroup, ctl?: GrokCallControl) => {
      seen.push(ctl!.signal!);
      await attempt(ctl); await attempt(ctl); // one retry
      return scan(group, group === 'markets' ? [base()] : []);
    });
    deps.writeCounterCase = vi.fn(async (c: RawIntentCandidate, ctl?: GrokCallControl) => {
      seen.push(ctl!.signal!);
      await attempt(ctl); await attempt(ctl); await attempt(ctl); // two retries
      return { text: `against ${c.topic}`, citations: [] };
    });
    const out = await runXIntents(deps);
    expect(seen).toHaveLength(4);
    for (const signal of seen) {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal.aborted).toBe(false);
    }
    // 3 scans + 3 scan retries + 1 counter-case + 2 counter-case retries.
    expect(out.grokCalls).toBe(9);
  });

  it('charges scan retries to the daily cap before any counter-case starts', async () => {
    // Cap 30, 24 used earlier: 3 scans + 3 scan retries reach 30, so no counter-case may run.
    const { deps, inserted } = harness({ store: { grokCallsToday: vi.fn(async () => 24) } });
    deps.scanGroup = vi.fn(async (group: IntentGroup, ctl?: GrokCallControl) => {
      await attempt(ctl); await attempt(ctl); // one retry each
      return scan(group, group === 'markets' ? [base()] : []);
    });
    const out = await runXIntents(deps);
    expect(deps.writeCounterCase).not.toHaveBeenCalled();
    expect(inserted[0].counterCase).toBeNull();
    expect(out.grokCalls).toBe(6);
    expect(out.callsToday).toBe(30);
  });

  it('fills missing counter-cases on earlier drafts with the calls left, and counts them', async () => {
    const old = { id: 'old1', group: 'world', topic: 'Shutdown', question: 'Will OPM report a shutdown on 2026-12-12?', citations: [{ url: 'https://x.com/a/status/9', title: null, kind: 'x' }] } as unknown as XIntent;
    const { deps, store } = harness({ store: { draftsMissingCounterCase: vi.fn(async () => [{ ...old, id: 'i0' } as XIntent, old]) } });
    const out = await runXIntents(deps);
    expect(deps.writeCounterCase).toHaveBeenCalledTimes(2); // the new draft, then old1 (i0 was just stored)
    // Only the counter-case's own citations: the discovery ones stay where they are.
    expect(store.setCounterCase).toHaveBeenCalledWith(CHAIN, 'old1', 'against Shutdown', [
      { url: 'https://www.bls.gov/x', title: 'BLS', kind: 'web' },
    ]);
    expect(out).toMatchObject({ counterCases: 1, backfilled: 1, grokCalls: 5 });
  });

  it('backfills nothing when the daily cap is used up', async () => {
    const { deps, store } = harness({ store: { grokCallsToday: vi.fn(async () => 26) } });
    const out = await runXIntents(deps);
    expect(out.grokCalls).toBe(4);
    expect(store.draftsMissingCounterCase).not.toHaveBeenCalled();
  });
});

describe('budget (Stage B, plan phase 15)', () => {
  type Budget = NonNullable<XIntentsJobDeps['budget']>;
  type Plan = Awaited<ReturnType<Budget['plan']>>;
  const plan = (over: Partial<Plan> = {}): Plan => ({
    enforce: true, mode: 'normal', limiting: 'X Intents daily budget', remaining: 0.9, allowanceUsd: null, notes: [],
    policy: { paidAllowed: true, scanGroups: ['markets', 'world', 'trending'], maxCounterCases: null, backfill: true },
    scanEstimateUsd: 2, counterEstimateUsd: 0.25, ...over,
  });
  const budget = (p: Plan, refuse: (feature: string, n: number) => boolean = () => false) => {
    let n = 0;
    const b = {
      plan: vi.fn(async () => p),
      reserve: vi.fn(async (feature: string) => (refuse(feature, ++n) ? null : `h${n}`)),
      release: vi.fn(async () => undefined),
      reporter: vi.fn(() => async () => undefined),
    };
    return b;
  };
  const two = { markets: scan('markets', [base(), base({ topic: 'CPI', question: 'Will US CPI for November 2026 exceed 3.0%?', deadline: '2026-12-10' })]) };

  it('enforcing: an attempt that cannot be counted takes no spending hold (pre-live audit 1.7)', async () => {
    const { deps } = harness({ store: { takeGrokSlot: vi.fn(async () => { throw new Error('db down'); }) } });
    const b = budget(plan());
    deps.budget = b;
    const out = await runXIntents(deps);
    expect(out.grokCalls).toBe(0);
    // Counted first, held second: a hold released with no attempt would stay counted as unreconciled.
    expect(b.reserve).not.toHaveBeenCalled();
    expect(b.release).not.toHaveBeenCalled();
  });

  it('records usage with no holds when enforcement is off', async () => {
    const { deps } = harness();
    const b = budget(plan({ enforce: false }));
    deps.budget = b;
    const out = await runXIntents(deps);
    expect(out.stored).toBe(1);
    expect(b.reserve).not.toHaveBeenCalled();
    expect(b.reporter).toHaveBeenCalledWith('x-intents.scan', expect.objectContaining({ runId: 'run-1', holdId: null }));
    const control = vi.mocked(deps.scanGroup).mock.calls[0][1];
    expect(control?.onUsage).toBeTypeOf('function');
  });

  it('skips the run, with no paid call, when the mode allows none (and says why)', async () => {
    for (const mode of ['critical', 'exhausted', 'unconfigured'] as const) {
      const { deps, store } = harness();
      deps.budget = budget(plan({ mode, limiting: mode === 'unconfigured' ? null : 'X Intents daily budget',
        policy: { paidAllowed: false, scanGroups: [], maxCounterCases: 0, backfill: false } }));
      const out = await runXIntents(deps);
      expect(out.skipped).toMatch(new RegExp(`Budget mode ${mode}`));
      expect(store.startRun).not.toHaveBeenCalled();
      expect(deps.scanGroup).not.toHaveBeenCalled();
    }
  });

  it('holds and releases the estimate around every paid call', async () => {
    const { deps } = harness();
    const b = budget(plan());
    deps.budget = b;
    const out = await runXIntents(deps);
    expect(b.reserve.mock.calls.map((c) => c[0])).toEqual(['x-intents.scan', 'x-intents.scan', 'x-intents.scan', 'x-intents.counter-case']);
    expect(b.release).toHaveBeenCalledTimes(4);
    expect(out.budget).toMatchObject({ enforce: true, mode: 'normal', heldUsd: 6.25, refused: 0, skippedGroups: [] });
  });

  it('scans only the groups the mode allows; a group left out is unseen, not failed', async () => {
    const { deps, store } = harness({
      store: { liveIntentsForRescore: vi.fn(async () => [{ id: 'old', group: 'trending' as const, topic: 'x', question: 'Will x?', heat: 50, heatFlags: [], peakHeat: 50, lastObservedAt: NOW.toISOString(), heatHistory: [] }]) },
    });
    deps.budget = budget(plan({ mode: 'conservation', policy: { paidAllowed: true, scanGroups: ['markets', 'world'], maxCounterCases: 3, backfill: false } }));
    const out = await runXIntents(deps);
    expect(vi.mocked(deps.scanGroup).mock.calls.map((c) => c[0])).toEqual(['markets', 'world']);
    expect(out.budget?.skippedGroups).toEqual(['trending']);
    expect(store.recordActivityState).toHaveBeenCalledWith(CHAIN, 'old', 'awaiting_update', null);
    expect(out.verifyFailed).toBe(0);
  });

  it('fits the scans to the run allowance, and skips the run when not even one fits', async () => {
    const { deps } = harness();
    deps.budget = budget(plan({ allowanceUsd: 4.5 }));
    const out = await runXIntents(deps);
    expect(vi.mocked(deps.scanGroup).mock.calls.map((c) => c[0])).toEqual(['markets', 'world']);
    expect(out.counterCases).toBe(1); // 4 + 0.25 <= 4.5

    const low = harness();
    low.deps.budget = budget(plan({ allowanceUsd: 1.5 }));
    const skipped = await runXIntents(low.deps);
    expect(skipped.skipped).toMatch(/does not cover one scan/);
    expect(low.deps.scanGroup).not.toHaveBeenCalled();
  });

  it('a refused hold stops that call and every later counter-case, and the drafts are still stored', async () => {
    const { deps, inserted } = harness({ scans: two });
    const b = budget(plan(), (feature) => feature === 'x-intents.counter-case');
    deps.budget = b;
    const out = await runXIntents(deps);
    // The counter-case gate refused before any request: no attempt was granted and no counter-case written.
    expect(out.counterCases).toBe(0);
    expect(b.release).toHaveBeenCalledTimes(3); // the three scan holds only
    expect(inserted).toHaveLength(2);
    expect(out.budget?.refused).toBeGreaterThanOrEqual(1);
    expect(out.grokCalls).toBe(3);
  });

  it('a refused scan hold leaves that group unseen and the run goes on', async () => {
    const { deps } = harness();
    deps.budget = budget(plan(), (feature, n) => feature === 'x-intents.scan' && n === 1);
    const out = await runXIntents(deps);
    expect(out.budget?.skippedGroups).toEqual(['markets']);
    expect(out.verifyFailed).toBe(0);
    expect(out.grokCalls).toBe(2);
  });

  it('every attempt, retries included, takes its own hold and reports to it (audit 2)', async () => {
    const { deps } = harness();
    const b = budget(plan());
    deps.budget = b;
    deps.scanGroup = vi.fn(async (group: IntentGroup, ctl?: GrokCallControl) => {
      await attempt(ctl); await attempt(ctl); // one retry
      return scan(group, group === 'markets' ? [base()] : []);
    });
    const out = await runXIntents(deps);
    expect(b.reserve.mock.calls.map((c) => c[0])).toEqual([...Array(6).fill('x-intents.scan'), 'x-intents.counter-case']);
    expect(b.release).toHaveBeenCalledTimes(7);
    const holds = b.reporter.mock.calls.map((c) => (c as unknown as [string, { holdId: string | null }])[1].holdId).filter(Boolean);
    expect(new Set(holds).size).toBe(7);
    expect(out.grokCalls).toBe(7);
    expect(out.budget?.heldUsd).toBe(12.25);
  });

  it('the last slot: a retry after a retryable failure is refused and sends nothing (audit 2)', async () => {
    // Cap 30, 27 used: the 3 first scan attempts take the last slots; every retry is refused before any request.
    const { deps } = harness({ store: { grokCallsToday: vi.fn(async () => 27) } });
    let requests = 0;
    deps.scanGroup = vi.fn(async (group: IntentGroup, ctl?: GrokCallControl) => {
      if (await attempt(ctl)) requests += 1; // the first attempt fails with a 503...
      if (await attempt(ctl)) requests += 1; // ...and the retry asks the gate again
      return scan(group, group === 'markets' ? [base()] : []);
    });
    const out = await runXIntents(deps);
    expect(requests).toBe(3);
    expect(out.grokCalls).toBe(3);
    expect(out.callsToday).toBe(30);
    expect(out.counterCases).toBe(0);
  });

  it('skips the run (fails closed) when the budget cannot be read', async () => {
    const { deps, store } = harness();
    const b = budget(plan());
    b.plan.mockRejectedValue(new Error('ledger down'));
    deps.budget = b;
    const out = await runXIntents(deps);
    expect(out.skipped).toMatch(/budget could not be read: ledger down/i);
    expect(store.startRun).not.toHaveBeenCalled();
  });

  it('caps counter-cases in conservation mode and skips backfill when the mode says so', async () => {
    const many = { markets: scan('markets', [0, 1, 2, 3, 4].map((i) => base({ topic: `T${i}`, question: `Will US CPI for November 2026 exceed ${3 + i / 10}%?`, deadline: '2026-12-10' }))) };
    const { deps, store } = harness({ scans: many, store: { draftsMissingCounterCase: vi.fn(async () => []) } });
    deps.budget = budget(plan({ mode: 'conservation', policy: { paidAllowed: true, scanGroups: ['markets', 'world'], maxCounterCases: 3, backfill: false } }));
    const out = await runXIntents(deps);
    expect(out.counterCases).toBe(3);
    expect(store.draftsMissingCounterCase).not.toHaveBeenCalled();
  });
});

describe('no second identical price market (live rule)', () => {
  const btc = (over: Partial<RawIntentCandidate> = {}) => base({
    kind: 'price', topic: 'BTC', question: 'Will Bitcoin be at or above $100,000 at 12:00 UTC on December 20, 2026?', deadline: '2026-12-20',
    deadlineTime: '2026-12-20T12:00:00Z', rule: 'YES if the CoinGecko BTC/USD price at 2026-12-20 12:00 UTC is at or above $100,000.',
    sourceName: 'CoinGecko', sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin', symbol: 'BTC', threshold: 100_000, ...over,
  });

  it('rejects a price draft with the same coin, threshold and time as a live intent or an earlier draft, worded differently', async () => {
    const live = { ...btc(), id: 'live-1', status: 'published' } as unknown as XIntent;
    const reworded = btc({ question: 'Will BTC be at or above $100,000 at 12:00 UTC on Dec 20, 2026?' });
    const h = harness({ scans: { markets: scan('markets', [reworded]) }, store: { livePriceIntents: vi.fn(async () => [live]) } });
    const out = await runXIntents(h.deps);
    expect(h.inserted).toHaveLength(0);
    expect(out.rejected[0].reasons.join(' ')).toMatch(/duplicate price market: same coin, threshold and time as published intent live-1/);

    const twice = harness({ scans: { markets: scan('markets', [btc(), reworded]) } });
    const out2 = await runXIntents(twice.deps);
    expect(twice.inserted).toHaveLength(1);
    expect(out2.rejected[0].reasons.join(' ')).toMatch(/duplicate price market: .*earlier draft in this run/);
  });

  it('keeps ladder steps: another threshold at the same time is a different market', async () => {
    const h = harness({ scans: { markets: scan('markets', [btc(), btc({ threshold: 110_000, question: 'Will Bitcoin be at or above $110,000 at 12:00 UTC on December 20, 2026?', rule: 'YES if the CoinGecko BTC/USD price at 2026-12-20 12:00 UTC is at or above $110,000.' })]) } });
    await runXIntents(h.deps);
    expect(h.inserted).toHaveLength(2);
  });
});

describe('price drafts are stored with wording written from the oracle parameters', () => {
  it('replaces a valid price draft\'s question and rule with the canonical wording', async () => {
    const h = harness({ scans: { markets: scan('markets', [base({
      kind: 'price', topic: 'BTC', question: 'Will BTC be at or above $100,000 at 12:00 UTC on Dec 20?', deadline: '2026-12-20',
      deadlineTime: '2026-12-20T12:00:00Z', rule: 'YES if the CoinGecko BTC/USD price at 2026-12-20 12:00 UTC is at or above $100,000.',
      sourceName: 'CoinGecko', sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin', symbol: 'BTC', threshold: 100_000,
    })]) } });
    await runXIntents(h.deps);
    expect(h.inserted).toHaveLength(1);
    expect(h.inserted[0]).toMatchObject({
      question: 'Will Bitcoin (BTC) be at or above $100,000 at 12:00 UTC on December 20, 2026?',
      rule: 'YES if the CoinGecko USD price of BTC is at or above $100,000 at 12:00 UTC on December 20, 2026 (2026-12-20T12:00:00Z). NO otherwise.',
    });
  });

  it('rejects a price draft whose wording contradicts its oracle time instead of rewriting it', async () => {
    const h = harness({ scans: { markets: scan('markets', [base({
      kind: 'price', topic: 'BTC', question: 'Will Bitcoin be at or above $100,000 at 09:00 ET on December 20, 2026?', deadline: '2026-12-20',
      deadlineTime: '2026-12-20T12:00:00Z', rule: 'YES if the CoinGecko BTC/USD price at 2026-12-20 12:00 UTC is at or above $100,000.',
      sourceName: 'CoinGecko', sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin', symbol: 'BTC', threshold: 100_000,
    })]) } });
    const out = await runXIntents(h.deps);
    expect(h.inserted).toHaveLength(0);
    expect(out.rejected[0].reasons.join(' ')).toMatch(/09:00 ET/);
  });
});

describe('quality score in shadow mode (Stage C)', () => {
  it('stores the score with each draft and counts decisions, without changing what is stored or its order', async () => {
    const two = { markets: scan('markets', [base(), base({ topic: 'CPI', question: 'Will US CPI for November 2026 exceed 3.0%?', rule: 'YES if the BLS reports CPI above 3.0%.', deadline: '2026-12-10' })]) };
    const off = harness({ scans: two });
    await runXIntents(off.deps);
    const on = harness({ scans: two, cfg: { qualityShadow: true } });
    const out = await runXIntents(on.deps);
    expect(on.inserted.map((d) => d.question)).toEqual(off.inserted.map((d) => d.question));
    expect(off.inserted.every((d) => d.evidence?.quality === undefined)).toBe(true);
    for (const d of on.inserted) expect(d.evidence?.quality).toMatchObject({ version: 'x-intents-quality-8' });
    expect(Object.values(out.quality ?? {}).reduce((a, b) => a + b, 0)).toBe(2);
    expect(off.deps.config.qualityShadow).toBeFalsy();
  });

  it('records an equivalent existing intent or earlier draft in this run, and still stores every draft', async () => {
    const first = base();
    const twin = base({ topic: 'Same', question: `${first.question.replace(/\?$/, '')} ?` });
    const existing = { ...base({ topic: 'Old' }), id: 'old-1', status: 'published', decidedAt: null } as unknown as XIntent;
    const intentsForEquivalence = vi.fn(async () => [existing]);
    const on = harness({ scans: { markets: scan('markets', [first, twin]) }, cfg: { qualityShadow: true }, store: { intentsForEquivalence } });
    await runXIntents(on.deps);
    const off = harness({ scans: { markets: scan('markets', [first, twin]) } });
    await runXIntents(off.deps);
    expect(on.inserted.map((d) => d.question)).toEqual(off.inserted.map((d) => d.question));
    const eq = on.inserted.map((d) => d.evidence?.quality?.equivalence);
    expect(eq[0]).toMatchObject({ relation: 'equivalent', blocking: true, match: { id: 'old-1', status: 'published' } });
    expect(on.inserted[0].evidence?.quality?.hardRejections.join(' ')).toMatch(/duplicate: equivalent to published intent old-1/);
    expect(intentsForEquivalence).toHaveBeenCalledWith(CHAIN, 14);
    expect(off.inserted.every((d) => d.evidence?.quality === undefined)).toBe(true);
  });

  it('compares within the run when the store cannot read existing intents, and never fails the run for it', async () => {
    const first = base();
    const twin = base({ topic: 'Same', question: `${first.question.replace(/\?$/, '')} ?` });
    const failing = vi.fn(async () => { throw new Error('db down'); });
    const on = harness({ scans: { markets: scan('markets', [first, twin]) }, cfg: { qualityShadow: true }, store: { intentsForEquivalence: failing } });
    const out = await runXIntents(on.deps);
    expect(out.errors.join(' ')).toMatch(/equivalence check.*db down/);
    const later = on.inserted.map((d) => d.evidence?.quality?.equivalence).find((e) => e?.match);
    expect(later).toMatchObject({ relation: 'equivalent', blocking: true, match: { status: 'batch' } });
  });

  it('records momentum from the cited post times, with the window counts, at no extra call', async () => {
    const on = harness({ cfg: { qualityShadow: true } });
    const out = await runXIntents(on.deps);
    expect(on.inserted[0].evidence?.quality?.momentum).toMatchObject({
      state: 'unavailable', basis: 'estimated', sample: { timedPosts: expect.any(Number), counts: { h1: expect.any(Number), d7: expect.any(Number) } },
    });
    const off = harness();
    expect(out.grokCalls).toBe((await runXIntents(off.deps)).grokCalls);
  });

  it('times only the topic posts the API itself cited, never ids the model wrote', async () => {
    const id = (hoursAgo: number) => String((BigInt(NOW.getTime() - hoursAgo * 3_600_000) - 1288834974657n) << 22n);
    const cited = `https://x.com/a/status/${id(2)}`;
    const written = `https://x.com/b/status/${id(3)}`;
    const c = base({ citations: [{ url: cited, title: null, kind: 'x' }, { url: written, title: null, kind: 'x' }] });
    const on = harness({ cfg: { qualityShadow: true }, scans: { markets: { ...scan('markets', [c]), apiCitations: [{ url: cited }] } } });
    await runXIntents(on.deps);
    expect(on.inserted[0].evidence?.quality?.momentum?.sample).toMatchObject({ timedPosts: 1, untimed: 1 });
    const none = harness({ cfg: { qualityShadow: true }, scans: { markets: scan('markets', [c]) } });
    await runXIntents(none.deps);
    expect(none.inserted[0].evidence?.quality?.momentum?.sample).toMatchObject({ timedPosts: 0, untimed: 2 });
  });

  it('is switched on only by X_INTENTS_QUALITY_SCORE=shadow', () => {
    expect(jobConfig({}).qualityShadow).toBe(false);
    expect(jobConfig({ X_INTENTS_QUALITY_SCORE: 'shadow' }).qualityShadow).toBe(true);
    expect(jobConfig({ X_INTENTS_QUALITY_SCORE: 'on' }).qualityShadow).toBe(false);
  });
});

describe('Stage C shadow pipeline in the job (X_INTENTS_SHADOW_ENRICH, X_INTENTS_RECHECK)', () => {
  const extraction = {
    version: 'x-intents-debate-1', measurement: 'estimated', structure: 'scheduled_decision', rejectReason: null, matchesQuestion: true,
    recent: null, whyGrowing: null, uncertainEvent: null, disputedOutcome: null, whyTradersCare: null,
    yesArguments: [{ text: 'y1', postUrl: 'https://x.com/i/status/11', grounded: true }, { text: 'y2', postUrl: 'https://x.com/i/status/12', grounded: true }],
    noArguments: [{ text: 'n1', postUrl: 'https://x.com/i/status/13', grounded: true }, { text: 'n2', postUrl: 'https://x.com/i/status/14', grounded: true }],
    upcoming: null, settlementSource: null, countsConsistent: true,
    counts: { postsRead: 60, relevant: 50, yes: 20, no: 20, neutral: 5, uncertain: 5, irrelevant: 10, yesAuthors: 18, noAuthors: 17, uniqueAuthors: 40, conversations: 3 },
  };
  const review = (final: string, rewrite: { question: string; rule: string } | null = null) =>
    ({ version: 'x-intents-review-1', items: {}, strongestRejectReason: 'r', grokDecision: final, reasons: [], rewrite, final, finalReasons: [`reviewer: ${final}`] });
  const shadowDeps = (over: Partial<NonNullable<XIntentsJobDeps['shadow']>> = {}): NonNullable<XIntentsJobDeps['shadow']> => ({
    extractDebate: vi.fn(async (_c, ctl) => ((await attempt(ctl))
      ? { ok: true as const, debate: extraction as never, model: 'grok-test', apiCitations: [] }
      : { ok: false as const, error: 'not attempted' })),
    checkSource: vi.fn(async (_c, ctl) => ((await attempt(ctl)) ? { ok: true as const, check: null, skipped: 'test' } : { ok: false as const, error: 'not attempted' })),
    reviewDraft: vi.fn(async (_c, _ctx, ctl) => ((await attempt(ctl))
      ? { ok: true as const, first: review('APPROVE') as never, second: null, calls: 1, final: 'APPROVE' as const, rewrite: null }
      : { ok: false as const, error: 'not attempted', calls: 1 })),
    sampleBaseline: vi.fn(async (topics, ctl) => ((await attempt(ctl))
      ? { ok: true as const, posts: new Map<number, { url: string }[]>(topics.map((_t: unknown, i: number) => [i, []])), model: 'grok-test' }
      : { ok: false as const, error: 'not attempted' })),
    recheckIntent: vi.fn(async (_i, ctl) => ((await attempt(ctl)) ? { kind: 'no_evidence' as const, reasons: ['none'] } : { kind: 'failed' as const, error: 'not attempted' })),
    ...over,
  });
  const on = { qualityShadow: true, shadow: { enrich: true, shortlist: 3, recheck: false } };
  const two = { markets: scan('markets', [base(), base({ topic: 'CPI', question: 'Will US CPI for November 2026 exceed 3.0%?', rule: 'YES if the BLS reports CPI above 3.0%.', deadline: '2026-12-10' })]) };

  it('records the enrichment on each shortlisted draft and compares shortlists; the stored rows are otherwise unchanged', async () => {
    const off = harness({ scans: two, cfg: { qualityShadow: true } });
    off.deps.shadow = shadowDeps();
    await runXIntents(off.deps);
    expect(off.deps.shadow.extractDebate).not.toHaveBeenCalled();

    const h = harness({ scans: two, cfg: on });
    h.deps.shadow = shadowDeps();
    const out = await runXIntents(h.deps);
    expect(h.inserted.map((r) => ({ ...r, evidence: { ...r.evidence, shadow: undefined } })))
      .toEqual(off.inserted.map((r) => ({ ...r, evidence: { ...r.evidence, shadow: undefined } })));
    for (const r of h.inserted) {
      expect(r.evidence?.shadow).toMatchObject({ version: 'x-intents-shadow-1', debate: { status: 'done' }, review: { status: 'done', value: { final: 'APPROVE' } } });
      // The test API cited nothing with an author, so independence is not claimed.
      expect(r.evidence?.shadow?.debate.status === 'done' && r.evidence.shadow.debate.value.authors.independence).toBe('unverified');
    }
    expect(out.shadow).toMatchObject({ shortlistSize: 3, failed: 0, refused: 0 });
    expect(out.shadow?.current.map((e) => e.topic)).toEqual(h.inserted.map((r) => r.topic));
    expect(out.shadow?.shadow).toHaveLength(2);
    // Scans 3, counter-cases 2, then per draft debate + source + review, and one baseline for the group.
    expect(out.grokCalls).toBe(3 + 2 + 2 * 3 + 1);
  });

  it('a reviewer REWRITE is recorded as a suggestion and never replaces the stored question or rule', async () => {
    const h = harness({ cfg: on });
    const rewrite = { question: 'Will the FOMC raise rates on December 9, 2026?', rule: 'YES if it does.' };
    h.deps.shadow = shadowDeps({
      reviewDraft: vi.fn(async (_c, _ctx, ctl) => {
        await attempt(ctl);
        return { ok: true as const, first: review('REWRITE', rewrite) as never, second: null, calls: 1, final: 'REWRITE' as const, rewrite: { candidate: null, refused: ['test'] } };
      }),
    });
    await runXIntents(h.deps);
    expect(h.inserted[0].question).toBe(base().question);
    expect(h.inserted[0].rule).toBe(base().rule);
    // A rule-only rewrite keeps the question: the rewrite check must not treat the draft as its own duplicate.
    const validate = vi.mocked(h.deps.shadow!.reviewDraft).mock.calls[0][3];
    expect(validate.liveQuestions?.has(base().question.trim().toLowerCase())).toBe(false);
    expect(h.inserted[0].evidence?.shadow?.review).toEqual({ status: 'done', value: { final: 'REWRITE', reasons: ['reviewer: REWRITE'], suggestedRewrite: rewrite, rewriteRefused: ['test'] } });
  });

  it('a provider failure is recorded as failed, a budget or cap refusal as refused, and the draft is stored either way', async () => {
    const h = harness({ cfg: on });
    h.deps.shadow = shadowDeps({ extractDebate: vi.fn(async (_c, ctl) => { await attempt(ctl); return { ok: false as const, error: 'debate extraction failed: HTTP 503' }; }) });
    const out = await runXIntents(h.deps);
    expect(h.inserted[0].evidence?.shadow?.debate).toEqual({ status: 'failed', error: 'debate extraction failed: HTTP 503' });
    expect(out.shadow?.failed).toBe(1);

    // Cap 30 with 26 used: 3 scans leave 1 call, kept for the planned counter-case. Every shadow call is refused,
    // sends nothing, and the counter-case is still written.
    const tight = harness({ cfg: on, store: { grokCallsToday: vi.fn(async () => 26) } });
    tight.deps.shadow = shadowDeps();
    const tightOut = await runXIntents(tight.deps);
    expect(tightOut.counterCases).toBe(1);
    expect(tight.inserted[0].counterCase).toBe('against Fed December decision');
    expect(tight.inserted[0].evidence?.shadow?.debate).toEqual({ status: 'refused', reason: expect.stringMatching(/kept for counter-cases|daily cap/) });
    expect(tightOut.shadow).toMatchObject({ refused: 4, done: 0, calls: 0 });
    expect(tightOut.grokCalls).toBe(4);
  });

  it('follows the budget mode: only in normal mode when enforcing; blocked counter-cases no longer stop it (independent audit, phase 5)', async () => {
    const plan = (mode: 'normal' | 'efficient' | 'conservation', maxCounterCases: number | null) => ({
      plan: vi.fn(async () => ({
        enforce: true, mode, limiting: 'X Intents daily budget', remaining: 0.5, allowanceUsd: null, notes: [],
        policy: { paidAllowed: true, scanGroups: ['markets', 'world', 'trending'] as IntentGroup[], maxCounterCases, backfill: false },
        scanEstimateUsd: 1, counterEstimateUsd: 0.25,
      })),
      reserve: vi.fn(async () => 'h'), release: vi.fn(async () => undefined), reporter: vi.fn(() => async () => undefined),
    });
    for (const [mode, cap, runs] of [['normal', null, true], ['efficient', null, false], ['conservation', 3, false], ['normal', 0, true]] as const) {
      const h = harness({ cfg: { ...on, shadow: { enrich: true, shortlist: 3, recheck: true } } });
      h.deps.shadow = shadowDeps();
      h.deps.budget = plan(mode, cap);
      const out = await runXIntents(h.deps);
      expect(vi.mocked(h.deps.shadow.extractDebate).mock.calls.length > 0).toBe(runs);
      if (!runs) expect(out.budget?.notes.join(' ')).toMatch(/Stage C shadow work skipped/);
    }
  });

  it('starts no shadow call after the time budget, and says so', async () => {
    const h = harness({ cfg: on });
    let clock = NOW.getTime();
    h.deps.now = () => new Date(clock);
    h.deps.timeBudgetMs = 1;
    h.deps.scanGroup = vi.fn(async (group: IntentGroup, ctl?: GrokCallControl) => {
      await attempt(ctl);
      clock += 10;
      return scan(group, group === 'markets' ? [base()] : []);
    });
    h.deps.shadow = shadowDeps();
    const out = await runXIntents(h.deps);
    expect(h.deps.shadow.extractDebate).not.toHaveBeenCalled();
    expect(h.inserted[0].evidence?.shadow?.debate).toEqual({ status: 'skipped_for_time' });
    expect(out.shadow?.skippedForTime).toBeGreaterThanOrEqual(3);
  });

  describe('targeted recheck of live intents no scan saw', () => {
    const liveOne = { id: 'old', group: 'markets' as const, topic: 'ECB', question: 'Will the ECB cut on December 17, 2026?', heat: 40, peakHeat: 50,
      heatFlags: [], lastObservedAt: '2026-12-05T10:00:00Z', heatHistory: [], status: 'published' as const, lastVerifiedAt: null, lastVerifyFailedAt: null };
    const run = async (recheck: NonNullable<XIntentsJobDeps['shadow']>['recheckIntent'], over: Partial<Store> = {}) => {
      const h = harness({ cfg: { shadow: { enrich: false, shortlist: 3, recheck: true } }, store: { liveIntentsForRescore: vi.fn(async () => [liveOne]), ...over } });
      h.deps.shadow = shadowDeps({ recheckIntent: recheck });
      return { h, out: await runXIntents(h.deps) };
    };

    it('found nothing: the time-based state, recorded as a completed verification (so the cooldown applies)', async () => {
      const { h, out } = await run(vi.fn(async (_i, ctl) => { await attempt(ctl); return { kind: 'no_evidence' as const, reasons: ['none'] }; }));
      expect(h.store.recordActivityState).toHaveBeenCalledWith(CHAIN, 'old', 'awaiting_update', null, NOW.toISOString());
      expect(out.recheck).toMatchObject({ picked: 1, noEvidence: 1 });
    });

    it('observed: new heat from the recheck', async () => {
      const heatInputs = { approxPosts: 5000, uniqueAuthors: 30, sampleSize: 40, top10AuthorShare: 0.2, newAccountShare: 0, sustained: true };
      const { h, out } = await run(vi.fn(async (_i, ctl) => { await attempt(ctl); return { kind: 'observed' as const, heatInputs, groundedPosts: 5 }; }));
      expect(h.store.recordObservation).toHaveBeenCalledWith(CHAIN, 'old', expect.objectContaining({ at: NOW.toISOString() }));
      expect(out.recheck?.observed).toBe(1);
    });

    it('failed at the provider: unknown, with the failure time', async () => {
      const { h, out } = await run(vi.fn(async (_i, ctl) => { await attempt(ctl); return { kind: 'failed' as const, error: 'recheck failed: HTTP 500' }; }));
      expect(h.store.recordActivityState).toHaveBeenCalledWith(CHAIN, 'old', 'unknown', NOW.toISOString(), null);
      expect(out.verifyFailed).toBe(1);
    });

    it('refused before any request: the honest time-based state, no failure and no verification recorded', async () => {
      const recheck = vi.fn(async (_i: unknown, ctl: GrokCallControl) => ((await attempt(ctl))
        ? { kind: 'no_evidence' as const, reasons: [] } : { kind: 'failed' as const, error: 'not attempted' }));
      const { h, out } = await run(recheck, { grokCallsToday: vi.fn(async () => 27) });
      expect(h.store.recordActivityState).toHaveBeenCalledWith(CHAIN, 'old', 'awaiting_update', null);
      expect(out.recheck).toMatchObject({ refused: 1, failed: 0 });
      expect(out.verifyFailed).toBe(0);
    });

    it('skips an intent tried within 24 hours', async () => {
      const recheck = vi.fn(async () => ({ kind: 'no_evidence' as const, reasons: [] }));
      const h = harness({ cfg: { shadow: { enrich: false, shortlist: 3, recheck: true } },
        store: { liveIntentsForRescore: vi.fn(async () => [{ ...liveOne, lastVerifiedAt: '2026-12-05T06:00:00Z' }]) } });
      h.deps.shadow = shadowDeps({ recheckIntent: recheck });
      await runXIntents(h.deps);
      expect(recheck).not.toHaveBeenCalled();
    });
  });
});

describe('local batch settings (presentation batch 2026-12-17)', () => {
  it('reads X_INTENTS_RUN_SECONDS, X_INTENTS_SCAN_ATTEMPTS and X_INTENTS_MAX_COUNTER_CASES only when valid', () => {
    expect(jobConfig({ X_INTENTS_RUN_SECONDS: '600', X_INTENTS_SCAN_ATTEMPTS: '1', X_INTENTS_MAX_COUNTER_CASES: '0' }))
      .toMatchObject({ runSeconds: 600, scanAttempts: 1, maxCounterCases: 0 });
    const ignored = jobConfig({ X_INTENTS_RUN_SECONDS: '100', X_INTENTS_SCAN_ATTEMPTS: '9', X_INTENTS_MAX_COUNTER_CASES: '-1' });
    expect(ignored).not.toHaveProperty('runSeconds');
    expect(ignored).not.toHaveProperty('scanAttempts');
    expect(ignored).not.toHaveProperty('maxCounterCases');
  });
  it('ignores X_INTENTS_RUN_SECONDS on Vercel, where the route is cut off at 300 s', () => {
    expect(jobConfig({ X_INTENTS_RUN_SECONDS: '600', VERCEL: '1' })).not.toHaveProperty('runSeconds');
  });
  it('keeps the production timers by default and stretches them for a longer local run', () => {
    expect(passTimes()).toEqual({ scanMs: 200_000, counterCaseMs: 230_000, grokDeadlineMs: 255_000, lastCallStartMs: 195_000 });
    // The scan stays under the 300 s header timeout of Node's fetch: a non-streaming reply sends no headers until done.
    expect(passTimes(600)).toEqual({ scanMs: 290_000, counterCaseMs: 460_000, grokDeadlineMs: 510_000, lastCallStartMs: 450_000 });
  });
  it('a longer run lets a slow scan attempt start where the default would refuse it', async () => {
    const run = async (runSeconds?: number) => {
      const { deps } = harness({ cfg: runSeconds ? { runSeconds } : {} });
      let clockMs = NOW.getTime();
      deps.now = () => new Date(clockMs);
      deps.scanGroup = vi.fn(async (group: IntentGroup, ctl?: GrokCallControl) => {
        clockMs = NOW.getTime() + 180_000; // each scan's attempt starts 180 s into the pass
        return (await attempt(ctl)) ? scan(group, group === 'markets' ? [base()] : []) : scan(group, [], [`${group}: not attempted`]);
      });
      return runXIntents(deps);
    };
    expect((await run()).attempts).toMatchObject({ dispatched: 0, refusedTime: 3 });
    // Three scans and the stored draft's counter-case.
    expect((await run(600)).attempts).toMatchObject({ dispatched: 4, refusedTime: 0 });
  });
  it('X_INTENTS_SCAN_ATTEMPTS=1: a retry or backup-key attempt after the first is refused and sends nothing', async () => {
    const { deps } = harness({ cfg: { scanAttempts: 1 } });
    const tries: boolean[] = [];
    deps.scanGroup = vi.fn(async (group: IntentGroup, ctl?: GrokCallControl) => {
      tries.push(await attempt(ctl), await attempt(ctl));
      return scan(group, []);
    });
    const out = await runXIntents(deps);
    expect(tries).toEqual([true, false, true, false, true, false]);
    expect(out.grokCalls).toBe(3);
  });
  it('X_INTENTS_MAX_COUNTER_CASES=0: no counter-case and no backfill, drafts are still stored', async () => {
    const { deps, inserted, store } = harness({ cfg: { maxCounterCases: 0 } });
    const out = await runXIntents(deps);
    expect(deps.writeCounterCase).not.toHaveBeenCalled();
    expect(store.draftsMissingCounterCase).not.toHaveBeenCalled();
    expect(inserted).toHaveLength(1);
    expect(inserted[0].counterCase).toBeNull();
    expect(out.counterCases).toBe(0);
  });
});
