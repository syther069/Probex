import { describe, expect, it } from 'vitest';
import { buildEvidence, draftFromStored, intentAsCandidate, LEGACY_EVIDENCE_GAP } from '@/lib/x-intents-job';
import { parseSourceCheck, settlementChecklist } from '@/lib/x-intents-source-terms';
import { scoreQuality } from '@/lib/x-intents-quality';
import { scoreHeat } from '@/lib/x-intents-rules';
import type { IntentEvidence, RawIntentCandidate, XIntent } from '@/lib/x-intents-types';

const NOW = new Date('2026-12-01T10:00:00Z');
const env = {};
/** An earnings call: scheduled, but not a known economic series (so only the stored release time marks it scheduled). */
const earnings: RawIntentCandidate = {
  group: 'markets', topic: 'Acme earnings', whyTrending: 'results day', kind: 'event',
  question: 'Will Acme Corp report fourth quarter 2026 revenue above $10 billion in its results on December 15, 2026?',
  rule: 'YES if the Acme Corp results press release published December 15, 2026 at 21:05 UTC reports fourth quarter 2026 revenue above $10 billion. NO otherwise.',
  ifUnclear: 'UNDETERMINED: if the release is delayed or not published, the market voids and refunds.',
  // Trading stops at 20:00 UTC, an hour before the release: the close is not the release.
  deadline: '2026-12-15', deadlineTime: '2026-12-15T20:00:00Z', releaseTime: '2026-12-15T21:05:00Z',
  sourceName: 'Acme Corp investor relations', sourceUrl: 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000000001',
  xLean: 0.62, xLeanState: 'available',
  heatInputs: { approxPosts: 4200, uniqueAuthors: 37, sampleSize: 40, top10AuthorShare: 0.3, newAccountShare: 0.05, sustained: true, repeatedTextShare: 0.1, topThreadShare: 0.2 },
  yesArguments: ['guidance raised'], noArguments: ['soft demand'], neutralPosts: 3, irrelevantPosts: 1,
  citations: [{ url: 'https://x.com/i/status/1999000000000000000', title: null, kind: 'x' }], symbol: null, threshold: null, watchWord: null,
};
const SEC = 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000000001';
const cited = [{ url: SEC }];
/** A reply that says the release is unscheduled and names no time: only the draft's own release time keeps it scheduled. */
const reply = JSON.stringify({
  publishesResult: 'yes', scheduled: 'no', institution: 'Acme Corp', indicator: 'quarterly revenue', referencePeriod: 'fourth quarter 2026',
  resultPageUrl: SEC, pastExampleUrl: null, scheduleUrl: null, scheduledPublication: null, notes: null,
});

/** The row the store keeps (jsonb round trip of the evidence included). */
function stored(c: RawIntentCandidate, evidence: IntentEvidence): XIntent {
  return {
    id: 'i1', chainId: 5042002, status: 'draft', group: c.group, kind: c.kind, category: 'ECONOMICS', ladderId: null, ladderStep: null,
    topic: c.topic, question: c.question, rule: c.rule, ifUnclear: c.ifUnclear, deadline: c.deadline, deadlineTime: c.deadlineTime ?? null,
    sourceName: c.sourceName, sourceUrl: c.sourceUrl, symbol: null, threshold: null, watchWord: null, heat: scoreHeat(c.heatInputs).heat,
    heatFlags: scoreHeat(c.heatInputs).flags, peakHeat: 0, xLean: c.xLean, xLeanState: c.xLeanState, approxPosts: c.heatInputs.approxPosts,
    venue: null, counterCase: null, citations: c.citations, counterCitations: [], evidence: JSON.parse(JSON.stringify(evidence)) as IntentEvidence,
    activityState: null, lastObservedAt: null, lastVerifiedAt: null, lastVerifyFailedAt: null, heatHistory: [], model: 'grok-test',
    createdAt: NOW.toISOString(), decidedAt: null, publishedMarketId: null, error: null,
  };
}
const evidenceFor = (c: RawIntentCandidate) => buildEvidence(c, scoreHeat(c.heatInputs), 'grok-test', NOW, undefined, undefined, {
  venueSearchComplete: true, groundedPostIds: ['1999000000000000000'], scanRunId: 'run-1',
});

describe('discovery evidence survives storage (independent audit, phase 2)', () => {
  it('stores the release, the separate trading close, the outcome, scoring inputs and completeness', () => {
    const e = evidenceFor(earnings);
    expect(e).toMatchObject({
      version: 2, scanRunId: 'run-1',
      settlement: { releaseTime: '2026-12-15T21:05:00Z', tradingCloseTime: '2026-12-15T20:00:00Z', sourceUrl: SEC },
      scoringInputs: { heatInputs: earnings.heatInputs, xLean: 0.62, xLeanState: 'available' },
      completeness: { venueSearchComplete: true, releaseTimeKnown: true, outcomeRecognised: false, groundedCitations: 1, citations: 1, authorVerification: 'unverified' },
    });
  });

  it('the audit case: partial before storage stays partial after it (the release time is no longer lost)', () => {
    const before = parseSourceCheck(reply, cited, earnings, env);
    expect(before.verdict).toBe('partial');
    const rebuilt = draftFromStored(stored(earnings, evidenceFor(earnings)))!.candidate;
    expect(rebuilt.releaseTime).toBe('2026-12-15T21:05:00Z');
    expect(rebuilt.deadlineTime).toBe('2026-12-15T20:00:00Z');
    expect(parseSourceCheck(reply, cited, rebuilt, env)).toEqual(before);
  });

  it('the same draft and research reply validate and score the same before and after persistence', () => {
    const rebuilt = draftFromStored(stored(earnings, evidenceFor(earnings)))!.candidate;
    expect(settlementChecklist(rebuilt, { now: NOW, env })).toEqual(settlementChecklist(earnings, { now: NOW, env }));
    expect(rebuilt.heatInputs).toEqual(earnings.heatInputs);
    const score = (c: RawIntentCandidate) => scoreQuality({ candidate: c, heat: scoreHeat(c.heatInputs), venue: null, venueSearchComplete: true, now: NOW, env, sourceCheck: parseSourceCheck(reply, cited, c, env) });
    expect(score(rebuilt)).toEqual(score(earnings));
    // The counter-case backfill rebuilds the same settlement terms.
    expect(intentAsCandidate(stored(earnings, evidenceFor(earnings))).releaseTime).toBe('2026-12-15T21:05:00Z');
  });

  it('an older (version 1) row is marked incomplete and its check is never upgraded to confirmed', () => {
    const rest: IntentEvidence = { ...evidenceFor(earnings), version: 1 };
    delete rest.settlement;
    delete rest.scoringInputs;
    delete rest.completeness;
    const legacy = stored(earnings, rest);
    const c = draftFromStored(legacy)!.candidate;
    expect(c.releaseTime).toBeNull();
    expect(c.storedEvidenceGaps).toEqual([LEGACY_EVIDENCE_GAP]);
    const r = parseSourceCheck(reply, cited, c, env);
    expect(r.verdict).toBe('partial');
    expect(r.reasons).toContain(LEGACY_EVIDENCE_GAP);
    // Even a reply that would otherwise be complete for an unscheduled event stays partial.
    const unscheduledReply = JSON.stringify({ ...JSON.parse(reply), referencePeriod: null });
    expect(parseSourceCheck(unscheduledReply, cited, c, env).verdict).toBe('partial');
  });

  it('a row with no evidence at all is incomplete too', () => {
    const none = { ...stored(earnings, evidenceFor(earnings)), evidence: null };
    expect(draftFromStored(none)).toBeNull();
    expect(intentAsCandidate(none).storedEvidenceGaps).toEqual([LEGACY_EVIDENCE_GAP]);
  });
});
