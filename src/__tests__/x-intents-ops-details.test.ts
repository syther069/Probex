import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { IntentEvidence, XIntent } from '@/lib/x-intents-types';
import type { QualityResult } from '@/lib/x-intents-quality';
import type { ShadowEvidence } from '@/lib/x-intents-shadow';
import { costText, qualityView, researchView, shortlistComparison, stepText } from '@/lib/x-intents-details';
import { newResearch, MAX_CLAIMS } from '@/lib/x-intents-research';
import { IntentDetails } from '@/app/probex-console-internal/creation/IntentDetails';

const quality = (over: Partial<QualityResult> = {}): QualityResult => ({
  version: 'x-intents-quality-8', lower: 36, upper: 93, decision: 'incomplete', hardRejections: [], horizon: 'short',
  lengthBand: 'preferred', venueRelation: 'related',
  components: [
    { key: 'disagreement', max: 20, points: 12, unknown: 0, basis: 'estimated', reasons: ['both sides argued'] },
    { key: 'demand', max: 15, points: 0, unknown: 15, basis: 'missing', reasons: ['venue volume is not measured'] },
  ],
  ...over,
});

const shadow = (over: Partial<ShadowEvidence> = {}): ShadowEvidence => ({
  version: 'x-intents-shadow-1', at: '2026-12-05T10:00:00.000Z', currentRank: 1, shadowRank: 2,
  debate: { status: 'failed', error: 'debate extraction failed: HTTP 503' },
  sourceCheck: { status: 'not_applicable', reason: 'price markets settle from CoinGecko' },
  review: { status: 'done', value: { final: 'REWRITE', reasons: ['reviewer: REWRITE'], suggestedRewrite: { question: 'Will the FOMC raise rates on December 9, 2026?', rule: 'YES if it does.' }, rewriteRefused: null } },
  momentum: { source: 'scan citations', baseline: { status: 'refused', reason: 'the budget did not allow it' },
    value: { state: 'unavailable', basis: 'estimated', growth: null, reasons: ['too few posts'], sample: { timedPosts: 3, untimed: 0, counts: {} as never, asOf: '2026-12-05T10:00:00.000Z' } } },
  quality: quality({ lower: 58, upper: 86 }),
  cost: { attempts: 3, billedUsd: 0.31, estimatedUsd: 0.05, unknownAttempts: 1 },
  ...over,
});

const evidence = (over: Partial<IntentEvidence> = {}): IntentEvidence => ({ quality: quality(), ...over } as IntentEvidence);

const intent = (over: Partial<XIntent> = {}): XIntent => ({
  id: '11111111-1111-4111-8111-111111111111', chainId: 5042002, status: 'draft', group: 'world', kind: 'event', category: 'POLITICS',
  ladderId: null, ladderStep: null, topic: 'Fed', question: 'Will the Fed raise rates in December 2026?', rule: 'YES if it does.',
  ifUnclear: 'NO', deadline: '2026-12-12', deadlineTime: null, sourceName: 'Fed', sourceUrl: 'https://www.federalreserve.gov',
  symbol: null, threshold: null, watchWord: null, heat: 50, heatFlags: [], peakHeat: 50, xLean: 0.42, xLeanState: 'available',
  counterCitations: [], evidence: null, activityState: null, lastObservedAt: null, lastVerifiedAt: null, lastVerifyFailedAt: null,
  heatHistory: [], approxPosts: 1200, venue: null, counterCase: null, citations: [], model: 'grok-4',
  createdAt: '2026-12-05T10:00:00.000Z', decidedAt: null, publishedMarketId: null, error: null,
  ...over,
});

describe('qualityView', () => {
  it('none without a stored score', () => {
    expect(qualityView(intent())).toBeNull();
  });

  it('prefers the enriched score and says which one it shows', () => {
    const v = qualityView(intent({ evidence: evidence({ shadow: shadow() }) }));
    expect(v).toMatchObject({ source: 'enriched', score: { lower: 58, upper: 86 }, stale: null });
    expect(qualityView(intent({ evidence: evidence() }))).toMatchObject({ source: 'discovery', score: { lower: 36 } });
  });

  it('marks a score out of date once the wording was edited after scoring', () => {
    const v = qualityView(intent({ evidence: evidence({ editedAt: '2026-12-05T11:30:00.000Z' }) }));
    expect(v?.stale).toMatch(/edited .*2026-12-05 11:30 UTC.*before the edit/);
  });
});

describe('stepText and costText', () => {
  it('names each state plainly, never as a pass', () => {
    expect(stepText({ status: 'failed', error: 'HTTP 503' })).toBe('Failed: HTTP 503');
    expect(stepText({ status: 'refused', reason: 'daily cap' })).toBe('Not run: daily cap');
    expect(stepText({ status: 'skipped_for_time' })).toBe('Not run: out of time in this run');
    expect(stepText({ status: 'not_applicable', reason: 'price' })).toBe('Not applicable: price');
  });

  it('separates billed, estimated and unknown cost', () => {
    expect(costText({ attempts: 3, billedUsd: 0.31, estimatedUsd: 0.05, unknownAttempts: 1 }))
      .toBe('3 calls: $0.31 billed, $0.05 estimated, 1 with unknown cost');
    expect(costText({ attempts: 0, billedUsd: 0, estimatedUsd: 0, unknownAttempts: 0 })).toBe('No paid calls');
  });
});

describe('shortlistComparison', () => {
  it('current: the run\'s top drafts by heat, enriched or not; shadow: the enriched ones by research score; older runs ignored', () => {
    // Drafts of one run share created_at (one insert transaction).
    const a = intent({ id: 'a', heat: 53, evidence: evidence({ shadow: shadow({ currentRank: 1, shadowRank: 2 }) }) });
    const b = intent({ id: 'b', heat: 48, evidence: evidence({ shadow: shadow({ currentRank: 3, shadowRank: 1 }) }) });
    const notEnriched = intent({ id: 'n', heat: 50 });
    const low = intent({ id: 'low', heat: 10 });
    const old = intent({ id: 'c', heat: 99, createdAt: '2026-12-04T10:00:00.000Z',
      evidence: evidence({ shadow: shadow({ at: '2026-12-04T10:00:00.000Z', currentRank: 1, shadowRank: 1 }) }) });
    const cmp = shortlistComparison([old, a, b, notEnriched, low]);
    expect(cmp?.at).toBe('2026-12-05T10:00:00.000Z');
    expect(cmp?.current.map((i) => i.id)).toEqual(['a', 'n']);
    expect(cmp?.shadow.map((i) => i.id)).toEqual(['b', 'a']);
    expect(shortlistComparison([intent()])).toBeNull();
  });
});

describe('IntentDetails', () => {
  const html = (i: XIntent, onUseRewrite?: (r: { question: string; rule: string }) => void) =>
    renderToStaticMarkup(createElement(IntentDetails, { intent: i, onUseRewrite }));

  it('shows the score range, each part with its reasons, the unknown points and the decision', () => {
    const out = html(intent({ evidence: evidence() }));
    expect(out).toContain('36–93');
    expect(out).toContain('Disagreement');
    expect(out).toContain('12 of 20');
    expect(out).toContain('15 unknown');
    expect(out).toContain('venue volume is not measured');
    expect(out).toMatch(/Incomplete/);
  });

  it('shows the review, a failed debate, the not-run baseline and the research cost', () => {
    const out = html(intent({ evidence: evidence({ shadow: shadow() }) }), () => undefined);
    expect(out).toContain('REWRITE');
    expect(out).toContain('Will the FOMC raise rates on December 9, 2026?');
    expect(out).toContain('Use this wording');
    expect(out).toContain('Failed: debate extraction failed: HTTP 503');
    expect(out).toContain('Not run: the budget did not allow it');
    expect(out).toContain('$0.31 billed');
  });

  it('a rewrite the code refused is shown with its reasons and offers no button', () => {
    const refused = shadow({ review: { status: 'done', value: { final: 'REWRITE', reasons: [], suggestedRewrite: { question: 'Will it be 4%?', rule: 'YES if 4%.' },
      rewriteRefused: ['the rewrite changes the numbers in the question'] } } });
    const out = html(intent({ evidence: evidence({ shadow: refused }) }), () => undefined);
    expect(out).toContain('Refused by the checks: the rewrite changes the numbers in the question');
    expect(out).not.toContain('Use this wording');
  });

  it('the out-of-date mark shows in the collapsed summary line', () => {
    const out = html(intent({ status: 'approved', evidence: evidence({ editedAt: '2026-12-05T11:30:00.000Z' }) }));
    expect(out).toMatch(/<summary[^>]*>[^<]*out of date/);
  });

  it('offers no rewrite button where wording cannot be edited', () => {
    expect(html(intent({ evidence: evidence({ shadow: shadow() }) }))).not.toContain('Use this wording');
  });

  it('shows which source evidence was verified, never a historical example as a confirmed release', () => {
    const check = {
      version: 'x-intents-source-check-2', measurement: 'model-read' as const, verdict: 'partial' as const, grokSaid: 'yes' as const, notes: null,
      reasons: ['historical publication only: no upcoming schedule verified on the source site'], evidenceUrl: 'https://www.bls.gov/news.release/cpi.htm', scheduledPublication: null,
      evidence: { level: 'historical_publication' as const, scheduled: true, officialSource: false, historicalPublication: true, upcomingSchedule: false, exactOutcome: false, institution: 'BLS', indicator: 'CPI', referencePeriod: 'November 2026' },
    };
    const out = html(intent({ evidence: evidence({ shadow: shadow({ sourceCheck: { status: 'done', value: check } }) }) }));
    expect(out).toContain('Historical publication verified');
    expect(out).toContain('Official source: not verified');
    expect(out).toContain('Upcoming schedule: not verified');
    expect(out).toContain('Exact outcome: not verified');
    expect(out).toContain('historical publication only');
  });

  it('shows nothing for a draft that was never scored', () => {
    expect(html(intent())).toBe('');
  });
});

describe('researchView (independent audit, phases 4 and 5)', () => {
  const NOW = new Date('2026-12-14T17:30:00.000Z');
  it('is null for a draft no enrich pass has touched', () => {
    expect(researchView(undefined, NOW)).toBeNull();
  });

  it('shows the state, the steps and the cost kept apart: billed, estimated, reserved and unknown', () => {
    const r = {
      ...newResearch('run-1', '2026-12-14T17:00:00.000Z'), state: 'retryable_failure' as const, attempts: 1, claims: 1,
      completedSteps: ['counter_case' as const, 'debate' as const],
      failedSteps: [{ step: 'source_check' as const, error: 'Invalid JSON', permanent: false, at: '2026-12-14T17:05:00.000Z' }],
      deferredSteps: [{ step: 'review' as const, reason: 'budget: would pass the $0.30 per-candidate cap' }],
      nextEligibleAt: '2026-12-14T17:20:00.000Z',
      cost: { attempts: 4, billedUsd: 0.4, estimatedUsd: 0.05, reservedUsd: 0.25, unknownAttempts: 1 },
    };
    expect(researchView(r, NOW)).toEqual({
      state: 'Retry due (failed step)',
      lines: [
        'Scan run run-1 · 1 of 3 attempts · 1 lease',
        'Done: counter-case, debate',
        'Failed: source check (Invalid JSON)',
        'Waiting: review (budget: would pass the $0.30 per-candidate cap)',
        'Next try from 2026-12-14T17:20:00.000Z',
      ],
      cost: '4 calls: $0.40 billed, $0.05 estimated, $0.25 reserved (not reconciled), 1 with unknown cost',
    });
  });

  it('names a draft whose leases all expired as abandoned', () => {
    const r = { ...newResearch('run-1', '2026-12-14T17:00:00.000Z'), state: 'processing' as const, claims: MAX_CLAIMS,
      claimId: 'c', claimExpiresAt: '2026-12-14T17:10:00.000Z' };
    expect(researchView(r, NOW)?.state).toBe('Abandoned: every pass stopped before saving; needs the operator');
  });
});

describe('IntentDetails research block', () => {
  it('shows the research state and the cost across passes, even before any shadow evidence', () => {
    const research = { ...newResearch('run-1', '2026-12-14T17:00:00.000Z'), state: 'deferred_budget' as const, claims: 1,
      completedSteps: ['counter_case' as const], cost: { attempts: 1, billedUsd: 0.21, estimatedUsd: 0, reservedUsd: 0, unknownAttempts: 0 } };
    const html = renderToStaticMarkup(createElement(IntentDetails, { intent: intent({ evidence: evidence({ research }) }) }));
    expect(html).toContain('Research: Waiting for budget');
    expect(html).toContain('Done: counter-case');
    expect(html).toMatch(/Cost across passes: (<!-- -->)?1 call: \$0\.21 billed/);
  });
});
