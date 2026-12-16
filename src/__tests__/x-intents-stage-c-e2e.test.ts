import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import recordedScan from './fixtures/xai/x-intents-scan-v2-markets-2026-12-05.json';
import debateFx from './fixtures/xai/x-intents-debate-handwritten.json';
import sourceFx from './fixtures/xai/x-intents-source-check-handwritten.json';
import reviewFx from './fixtures/xai/x-intents-review-handwritten.json';
import kalshiSearch from './fixtures/providers/kalshi-search-2026-12-05.json';
import polymarketSearch from './fixtures/providers/polymarket-search-2026-12-05.json';
import { runXIntents, type XIntentsFeature, type XIntentsJobDeps } from '@/lib/x-intents-job';
import { scanGroup, writeCounterCase } from '@/lib/x-intents-scan';
import { extractDebate } from '@/lib/x-intents-debate';
import { checkSource } from '@/lib/x-intents-source-check';
import { reviewDraft } from '@/lib/x-intents-review';
import { sampleBaseline } from '@/lib/x-intents-baseline';
import { recheckIntent } from '@/lib/x-intents-recheck';
import { checkVenues, type VenueFetch } from '@/lib/x-intents-venue';
import type { XaiUsageEvent } from '@/lib/xai';
import type { NewIntentDraft, XIntent } from '@/lib/x-intents-types';

// Step 4 of the audit plan: the real job entry point and the real call modules and xAI client, with only fetch, the
// store and the budget stubbed. The markets scan is the recorded 2026-12-05 reply; the debate and source-check replies
// and review replies are the hand-written fixtures (no recorded ones exist). The world scan fails at the provider
// (HTTP 400) and the budget refuses the first review hold.

const NOW = new Date('2026-12-05T10:12:00Z');
const CHAIN = 5042002;
const xUrls = recordedScan.citations.map((c) => c.url).filter((u) => /x\.com\/.+\/status\/\d+/.test(u));

const reply = (text: string, citations: string[], usd = 0.02) => new Response(JSON.stringify({
  id: `resp_${Math.random().toString(36).slice(2, 8)}`, model: 'grok-4.7', usage: { cost_in_usd_ticks: Math.round(usd * 1e10) },
  output: [{ type: 'message', content: [{ type: 'output_text', text, annotations: citations.map((url) => ({ type: 'url_citation', url })) }] }],
}), { status: 200, headers: { 'Content-Type': 'application/json' } });

type Kind = 'scan:markets' | 'scan:world' | 'scan:trending' | 'counter-case' | 'debate' | 'source-check' | 'review' | 'baseline' | 'recheck' | 'other';
function kindOf(prompt: string): Kind {
  if (prompt.startsWith('You help a prediction market')) {
    return prompt.includes('crypto, stocks') ? 'scan:markets' : prompt.includes('tech and AI') ? 'scan:trending' : 'scan:world';
  }
  if (prompt.startsWith('A prediction market asks')) return 'counter-case';
  if (prompt.includes('Find the real debate on X')) return 'debate';
  if (prompt.startsWith('Check whether an official source')) return 'source-check';
  if (prompt.includes('Review this draft prediction market')) return 'review';
  if (prompt.startsWith('For each numbered topic')) return 'baseline';
  if (prompt.startsWith('Find posts on X from the 48 hours')) return 'recheck';
  return 'other';
}

const sent: Kind[] = [];
const reviewPrompts: string[] = [];
const xaiFetch = vi.fn(async (_url: string, init?: RequestInit) => {
  const prompt = String(JSON.parse(String(init?.body ?? '{}')).input?.[0]?.content ?? '');
  const kind = kindOf(prompt);
  sent.push(kind);
  switch (kind) {
    case 'scan:markets': return reply(recordedScan.text, recordedScan.citations.map((c) => c.url), 0.9);
    case 'scan:world': return new Response('bad request', { status: 400 });
    case 'scan:trending': return reply('{"topics":[]}', [], 0.3);
    case 'counter-case': return reply('The case against: the data may not move as expected.', ['https://www.bls.gov/cpi/'], 0.05);
    case 'debate': return reply(JSON.stringify(debateFx.good), debateFx.apiCitations.map((c) => c.url), 0.25);
    case 'source-check': return reply(JSON.stringify(sourceFx.confirmed), sourceFx.apiCitations.map((c) => c.url), 0.03);
    case 'review':
      reviewPrompts.push(prompt);
      return reply(JSON.stringify(reviewFx.approve), [], 0.02);
    case 'baseline': {
      const n = (prompt.match(/^\d+\. /gm) ?? []).length || 1;
      const topics = Array.from({ length: n }, (_, i) => ({ index: i + 1, posts: xUrls.slice(i * 3, i * 3 + 3) }));
      return reply(JSON.stringify({ topics }), xUrls.slice(0, n * 3), 0.2);
    }
    case 'recheck': return reply('{}', [], 0.05);
    default: return reply('{}', [], 0.01);
  }
});

const kalshi = kalshiSearch.responses as Record<string, unknown>;
const polymarket = polymarketSearch.responses as Record<string, unknown>;
const venueFetch: VenueFetch = async (url) => {
  const u = new URL(url);
  const body = u.hostname.includes('kalshi')
    ? kalshi[u.searchParams.get('query') ?? ''] ?? { current_page: [] }
    : polymarket[u.searchParams.get('q') ?? ''] ?? { events: [] };
  return new Response(JSON.stringify(body), { status: 200 });
};

function setup(shadow: { enrich: boolean; recheck: boolean }) {
  const inserted: NewIntentDraft[] = [];
  const holds = { granted: [] as { feature: XIntentsFeature; id: string }[], refused: [] as XIntentsFeature[], released: [] as string[] };
  const usage: { feature: XIntentsFeature; holdId: string | null; event: XaiUsageEvent }[] = [];
  const store: XIntentsJobDeps['store'] = {
    lastRunStartedAt: vi.fn(async () => null),
    grokCallsToday: vi.fn(async () => 0),
    startRun: vi.fn(async () => 'run-e2e'),
    takeGrokSlot: vi.fn(async () => true),
    giveBackGrokSlot: vi.fn(async () => true),
    finishRun: vi.fn(async () => undefined),
    expireOldDrafts: vi.fn(async () => 0),
    liveIntentQuestions: vi.fn(async () => []),
    livePriceIntents: vi.fn(async () => []),
    intentsForEquivalence: vi.fn(async () => []),
    insertIntentDrafts: vi.fn(async (_c: number, drafts: NewIntentDraft[]) => {
      inserted.push(...drafts);
      return drafts.map((d, i) => ({ ...d, id: `d${i}` }) as unknown as XIntent);
    }),
    // A published intent in the markets group that this run's scan does not mention: the recheck's target.
    liveIntentsForRescore: vi.fn(async () => [{
      id: 'live-1', group: 'markets' as const, topic: 'ECB deposit rate', question: 'Will the ECB lower its deposit rate on December 17, 2026?',
      heat: 40, peakHeat: 55, heatFlags: [], lastObservedAt: '2026-12-05T02:00:00Z', heatHistory: [],
      status: 'published' as const, lastVerifiedAt: null, lastVerifyFailedAt: null,
    }]),
    recordObservation: vi.fn(async () => true),
    recordActivityState: vi.fn(async () => true),
    xIntentsSchemaReady: vi.fn(async () => true),
    draftsMissingCounterCase: vi.fn(async () => []),
    setCounterCase: vi.fn(async () => true),
  };
  let n = 0;
  const deps: XIntentsJobDeps = {
    chainId: CHAIN, network: 'testnet', now: () => NOW,
    config: {
      intervalHours: 4, dailyCallCap: 30, maxPerRun: 2, targetPerRun: 10, blockedElectionCountries: [], qualityShadow: true,
      shadow: { enrich: shadow.enrich, shortlist: 3, recheck: shadow.recheck },
    },
    store,
    scanGroup: (group, control) => scanGroup(group, { ...control, now: NOW }),
    checkVenues: (candidate) => checkVenues(candidate, { fetch: venueFetch, retryDelayMs: 0 }),
    writeCounterCase: (candidate, control) => writeCounterCase(candidate, control),
    shadow: {
      extractDebate: (candidate, control) => extractDebate(candidate, { ...control, now: NOW }),
      checkSource: (candidate, control) => checkSource(candidate, { ...control, now: NOW }),
      reviewDraft: (candidate, ctx, control, validate) => reviewDraft(candidate, ctx, { ...control, validate }),
      sampleBaseline: (topics, control) => sampleBaseline(topics, { ...control, now: NOW }),
      recheckIntent: (intent, control) => recheckIntent(intent, { ...control, now: NOW }),
    },
    newId: () => `L${++n}`,
    budget: {
      plan: async () => ({
        enforce: true, mode: 'normal', limiting: 'X Intents daily budget', remaining: 0.9, allowanceUsd: null, notes: [],
        policy: { paidAllowed: true, scanGroups: ['markets', 'world', 'trending'], maxCounterCases: null, backfill: false },
        scanEstimateUsd: 2, counterEstimateUsd: 0.25,
        estimates: { 'x-intents.debate': 0.3, 'x-intents.source-check': 0.05, 'x-intents.review': 0.05, 'x-intents.baseline': 0.4, 'x-intents.recheck': 0.15 },
      }),
      // The budget refuses the first review hold: a refusal must send nothing and be recorded as a refusal.
      reserve: async (feature) => {
        if (feature === 'x-intents.review' && !holds.refused.includes(feature)) {
          holds.refused.push(feature);
          return null;
        }
        const id = `h${holds.granted.length + 1}`;
        holds.granted.push({ feature, id });
        return id;
      },
      release: async (id) => { holds.released.push(id); },
      reporter: (feature, call) => async (event) => { usage.push({ feature, holdId: call.holdId, event }); },
    },
  };
  return { deps, store, inserted, holds, usage };
}

beforeEach(() => {
  sent.length = 0;
  reviewPrompts.length = 0;
  xaiFetch.mockClear();
  vi.stubEnv('XAI_API_KEY', 'test-key');
  vi.stubEnv('XAI_API_KEY_BACKUP', '');
  vi.stubGlobal('fetch', xaiFetch);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const withoutShadow = (rows: NewIntentDraft[]) => rows.map((r) => ({ ...r, evidence: r.evidence ? { ...r.evidence, shadow: undefined } : r.evidence }));

describe('Stage C through the real job entry point (recorded scan, mocked fetch, store and budget)', () => {
  it('discovers, shortlists, debates, checks sources, reviews (one refused), samples a baseline, scores and stores', async () => {
    const on = setup({ enrich: true, recheck: true });
    const result = await runXIntents(on.deps);

    // Discovery: the recorded markets scan; the world scan failed at the provider; trending returned nothing.
    expect(result.errors.join(' ')).toMatch(/world: scan failed: .*400/);
    expect(on.usage.some((u) => u.feature === 'x-intents.scan' && u.event.outcome === 'http_error' && u.event.status === 400)).toBe(true);
    expect(result.stored).toBeGreaterThanOrEqual(3);
    const s = result.shadow!;
    expect(s.shortlistSize).toBe(3);
    expect(s.current).toHaveLength(3);
    expect(s.shadow).toHaveLength(3);

    // The budget refused one review: that one sent nothing and is recorded as refused, not failed. The other two went
    // through the real reviewDraft, grokAsk and parseReview, with the debate's reading of X in the prompt.
    expect(on.holds.refused).toEqual(['x-intents.review']);
    expect(sent.filter((k) => k === 'review')).toHaveLength(2);
    for (const prompt of reviewPrompts) {
      expect(prompt).toContain('a separate reading of X posts');
      expect(prompt).toContain(debateFx.good.yesArguments[0].text);
    }
    const enriched = on.inserted.filter((r) => r.evidence?.shadow);
    expect(enriched).toHaveLength(3);
    const reviews = enriched.map((r) => r.evidence!.shadow!.review);
    expect(reviews.filter((x) => x.status === 'refused')).toEqual([{ status: 'refused', reason: 'the budget did not allow it' }]);
    expect(reviews.filter((x) => x.status === 'done')).toHaveLength(2);
    for (const r of enriched) {
      const sh = r.evidence!.shadow!;
      expect(sh.debate.status).toBe('done');
      if (sh.debate.status === 'done') {
        // The hand-written replies cite x.com/i/status links: no author, so independence stays unverified.
        expect(sh.debate.value.authors.independence).toBe('unverified');
        expect(sh.debate.value.outcome.state).toBe('model_confirmed');
      }
      expect(sh.sourceCheck.status).toBe(r.kind === 'price' ? 'not_applicable' : 'done');
      expect(sh.momentum.baseline.status).toBe('done');
      expect(sh.quality.version).toBe('x-intents-quality-8');
      expect(sh.cost.billedUsd).toBeGreaterThan(0);
      expect(sh.currentRank).toBeGreaterThan(0);
    }
    expect(s.refused).toBe(1);
    expect(s.cost.billedUsd).toBeGreaterThan(0);

    // Every hold the budget granted was released after its own attempt was recorded with it.
    expect(on.holds.released.sort()).toEqual(on.holds.granted.map((h) => h.id).sort());
    for (const h of on.holds.granted) expect(on.usage.some((u) => u.holdId === h.id)).toBe(true);

    // The recheck ran for the unseen published intent, found nothing, and recorded a completed verification.
    expect(sent).toContain('recheck');
    expect(on.store.recordActivityState).toHaveBeenCalledWith(CHAIN, 'live-1', 'awaiting_update', null, NOW.toISOString());
    expect(result.recheck).toMatchObject({ picked: 1, noEvidence: 1 });

    if (process.env.SHOW_SHADOW) {
      const row = (e: { topic: string; heat: number; lower: number | null; upper: number | null; decision: string | null; review: string | null }) =>
        `${e.topic.padEnd(22)} heat ${String(e.heat).padStart(3)}  score ${e.lower}-${e.upper} ${e.decision}  review ${e.review ?? '-'}`;
      console.log(['current shortlist:', ...s.current.map(row), 'shadow shortlist:', ...s.shadow.map(row)].join('\n'));
    }
  });

  it('with the shadow off it makes no Stage C call, and the stored drafts match the shadow run apart from evidence.shadow', async () => {
    const off = setup({ enrich: false, recheck: false });
    const offResult = await runXIntents(off.deps);
    expect(sent.filter((k) => ['debate', 'source-check', 'review', 'baseline', 'recheck'].includes(k))).toEqual([]);
    expect(offResult.shadow).toBeUndefined();
    expect(off.inserted.every((r) => r.evidence?.shadow === undefined)).toBe(true);

    sent.length = 0;
    const on = setup({ enrich: true, recheck: false });
    await runXIntents(on.deps);
    expect(withoutShadow(on.inserted)).toEqual(withoutShadow(off.inserted));
    expect(on.inserted.map((r) => r.question)).toEqual(off.inserted.map((r) => r.question));
  });
});
