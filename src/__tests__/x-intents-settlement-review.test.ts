import { describe, expect, it } from 'vitest';
import { settlementReview, questionRuleConflicts } from '@/lib/x-intents-settlement-review';
import { parseSourceCheck } from '@/lib/x-intents-source-terms';
import type { RawIntentCandidate, XIntent } from '@/lib/x-intents-types';

const BLS_RELEASE = 'https://www.bls.gov/news.release/cpi.nr0.htm';
const BLS_SCHEDULE = 'https://www.bls.gov/schedule/news_release/cpi.htm';
const cited = [{ url: BLS_RELEASE }, { url: BLS_SCHEDULE }];
/** Headline CPI for November 2026, released 10 December 2026 at 13:30 UTC. */
const cpi: RawIntentCandidate = {
  group: 'markets', topic: 'US CPI', whyTrending: 'w', kind: 'event',
  question: 'Will the BLS report that the US CPI for November 2026 rose 0.3% or more month over month in the release on December 10, 2026?',
  rule: 'YES if the Bureau of Labor Statistics CPI news release published December 10, 2026 at 13:30 UTC shows the seasonally adjusted all items CPI for November 2026 rose at or above 0.3% month over month. NO otherwise.',
  ifUnclear: 'UNDETERMINED: if the release is delayed or not published, the market voids and refunds.',
  deadline: '2026-12-10', deadlineTime: '2026-12-10T13:30:00Z', releaseTime: '2026-12-10T13:30:00Z',
  sourceName: 'U.S. Bureau of Labor Statistics', sourceUrl: 'https://www.bls.gov/cpi/', xLean: 0.5, xLeanState: 'available',
  heatInputs: { approxPosts: 5000, uniqueAuthors: 40, sampleSize: 40, top10AuthorShare: 0.2, newAccountShare: 0, sustained: true }, citations: [],
};
const reply = (over: Record<string, unknown> = {}) => JSON.stringify({
  publishesResult: 'yes', scheduled: 'yes', institution: 'U.S. Bureau of Labor Statistics', indicator: 'Consumer Price Index for All Urban Consumers, all items, seasonally adjusted, month over month',
  referencePeriod: 'November 2026', resultPageUrl: BLS_RELEASE, pastExampleUrl: null, scheduleUrl: BLS_SCHEDULE, scheduledPublication: '2026-12-10T13:30:00Z', notes: null, ...over,
});
/** A stored draft carrying a real source-check result (parsed, as the enrich pass stores it). */
const draft = (over: Record<string, unknown> = {}, extra: Partial<XIntent> = {}): XIntent => ({
  id: '11111111-1111-4111-8111-111111111111', chainId: 5042002, status: 'draft', group: 'markets', kind: 'event', category: 'ECONOMY',
  ladderId: null, ladderStep: null, topic: cpi.topic, question: cpi.question, rule: cpi.rule, ifUnclear: cpi.ifUnclear,
  deadline: cpi.deadline, deadlineTime: cpi.deadlineTime ?? null, sourceName: cpi.sourceName, sourceUrl: cpi.sourceUrl,
  symbol: null, threshold: null, watchWord: null, heat: 50, heatFlags: [], peakHeat: 50, xLean: 0.5, xLeanState: 'available', counterCitations: [],
  evidence: { shadow: { sourceCheck: { status: 'done', value: parseSourceCheck(reply(over), cited, cpi, {}) } } } as never,
  activityState: null, lastObservedAt: null, lastVerifiedAt: null, lastVerifyFailedAt: null, heatHistory: [], approxPosts: 5000,
  venue: null, counterCase: null, citations: [], model: 'grok-4', createdAt: '2026-12-09T10:00:00Z', decidedAt: null, publishedMarketId: null, error: null,
  ...extra,
} as XIntent);
const withVerdict = (verdict: string, reasons = ['r']) => draft({}, { evidence: { shadow: { sourceCheck: { status: 'done', value: { verdict, reasons } } } } as never });

describe('settlement conflicts: confirmed contradictions block, uncertainty warns (independent audit follow-up)', () => {
  it('a matching source check has nothing to say', () => {
    expect(settlementReview(draft())).toEqual({ blocking: [], warnings: [] });
  });

  it('wrong indicator, wrong reference period, wrong publication time and exposure while trading is open all block', () => {
    const core = settlementReview(draft({ indicator: 'Core CPI (all items less food and energy), seasonally adjusted, month over month' }));
    expect(core.blocking).toEqual([expect.stringMatching(/^wrong economic indicator: .*"core".*"headline"/)]);
    expect(settlementReview(draft({ referencePeriod: 'December 2026' })).blocking).toEqual([expect.stringMatching(/^wrong reference period: /)]);
    expect(settlementReview(draft({ scheduledPublication: '2026-12-10T13:45:00Z' })).blocking).toEqual([expect.stringMatching(/^incorrect publication time: .*13:30:00Z/)]);
    expect(settlementReview(draft({ scheduledPublication: '2026-12-10T12:40:00Z' })).blocking).toEqual([expect.stringMatching(/^result exposed while trading is open: /)]);
    for (const r of [core]) expect(r.warnings).toEqual([]);
  });

  it('an incompatible settlement source and an oracle-term clash from the checklist block', () => {
    const r = settlementReview(draft({}, { evidence: { quality: { hardRejections: [
      'settlement: X or social posts can never settle a market',
      'settlement: the rule names Coinbase but the oracle reads CoinGecko',
      'settlement: the result is published before trading closes (web check)',
      'outcome horizon is outside 24 hours to under one year',
    ] } } as never }));
    expect(r.blocking).toEqual([
      'incompatible settlement source: X or social posts can never settle a market',
      'settlement terms contradict the oracle: the rule names Coinbase but the oracle reads CoinGecko',
    ]);
  });

  it('uncertainty and incomplete evidence are warnings, never blocking', () => {
    expect(settlementReview(withVerdict('not_found'))).toEqual({ blocking: [], warnings: [expect.stringMatching(/^uncertain: the source check found no page/)] });
    expect(settlementReview(withVerdict('cannot_tell'))).toEqual({ blocking: [], warnings: [expect.stringMatching(/^uncertain: the source check could not tell/)] });
    expect(settlementReview(withVerdict('partial', ['the reference period was not named']))).toEqual({ blocking: [], warnings: ['incomplete evidence: the reference period was not named'] });
    const failed = draft({}, { evidence: { shadow: { sourceCheck: { status: 'failed', error: 'timeout' } } } as never });
    expect(settlementReview(failed)).toEqual({ blocking: [], warnings: ['uncertain: the source check did not finish (timeout)'] });
    // No Stage C check at all: nothing to say (the card shows no evidence).
    expect(settlementReview(draft({}, { evidence: null }))).toEqual({ blocking: [], warnings: [] });
  });

  it('a question and rule that disagree on the threshold or the comparison block', () => {
    const q = (question: string, rule: string) => questionRuleConflicts({ question, rule });
    expect(q('Will US unemployment be at or above 4.5% in November 2026?', 'YES if the rate is above 4.5%. NO otherwise.'))
      .toEqual([expect.stringMatching(/^contradictory comparison: the question says at or above, the rule says above/)]);
    expect(q('Will US unemployment be at or above 4.5% in November 2026?', 'YES if the rate is at or above 4.6%. NO otherwise.'))
      .toEqual([expect.stringMatching(/^contradictory threshold: the question says 4.5, the rule says 4.6/)]);
    // The rule's NO clause names the other side: no contradiction.
    expect(q('Will US unemployment be below 4.5% in November 2026?', 'YES if the rate is below 4.5%; NO if it is at or above 4.5%.')).toEqual([]);
    expect(q('Will the Fed cut rates on December 16, 2026?', 'YES if the FOMC cuts the target range; NO if it raises or holds it.')).toEqual([]);
    expect(q(cpi.question, cpi.rule)).toEqual([]);
    // Dollar amounts and thousands separators are compared too.
    expect(q('Will the Nvidia 10-Q report revenue at or above $40 billion?', 'YES if the 10-Q shows revenue above $40 billion. NO otherwise.'))
      .toEqual([expect.stringMatching(/^contradictory comparison: the question says at or above, the rule says above/)]);
    expect(q('Will Bitcoin be at or above $100,000 at 00:00 UTC on January 31, 2027?', 'YES if CoinGecko shows BTC at or above $105,000 at 00:00 UTC on January 31, 2027. NO otherwise.'))
      .toEqual([expect.stringMatching(/^contradictory threshold: the question says 100000, the rule says 105000/)]);
    expect(q('Will Bitcoin be at or above $100,000 at 00:00 UTC on January 31, 2027?', 'YES if CoinGecko shows BTC at or above $100,000 at 00:00 UTC on January 31, 2027. NO otherwise.')).toEqual([]);
    // The same amount written another way is not a contradiction.
    expect(q('Will November 2026 payrolls be at or above 150 thousand?', 'YES if the release shows payrolls at or above 150,000. NO otherwise.')).toEqual([]);
    expect(q('Will Bitcoin be at or above $100k on January 31, 2027?', 'YES if CoinGecko shows BTC at or above $100,000 at 00:00 UTC on January 31, 2027. NO otherwise.')).toEqual([]);
    expect(q('Will November 2026 payrolls be at or above 150 thousand?', 'YES if the release shows payrolls at or above 175,000. NO otherwise.'))
      .toEqual([expect.stringMatching(/^contradictory threshold: the question says 150000, the rule says 175000/)]);
    // Uncertainty is not a contradiction: a rule with no YES clause is not compared.
    expect(q('Will US unemployment be at or above 4.5%?', 'Settles on the BLS release.')).toEqual([]);
    const r = settlementReview(draft({}, { question: 'Will US unemployment be at or above 4.5% in November 2026?', rule: 'YES if the rate is above 4.5%. NO otherwise.', evidence: null }));
    expect(r.blocking).toHaveLength(1);
  });
});

describe('settlement conflicts: edits are revalidated against the stored evidence', () => {
  const HEADLINE_RULE = cpi.rule;
  const CORE_RULE = 'YES if the Bureau of Labor Statistics CPI news release published December 10, 2026 at 13:30 UTC shows the seasonally adjusted core CPI (all items less food and energy) for November 2026 rose at or above 0.3% month over month. NO otherwise.';
  const CORE_Q = 'Will the BLS report that US core CPI for November 2026 rose 0.3% or more month over month in the release on December 10, 2026?';

  it('an edit that corrects the indicator lifts the block, and says the web check ran on the old wording', () => {
    const stored = draft({ indicator: 'Core CPI (all items less food and energy), seasonally adjusted, month over month' });
    expect(settlementReview(stored).blocking).toHaveLength(1);
    const r = settlementReview(stored, { question: CORE_Q, rule: CORE_RULE });
    expect(r.blocking).toEqual([]);
    expect(r.warnings).toEqual([expect.stringMatching(/^edited after the source check: /)]);
  });

  it('an edit that introduces a contradiction blocks even on a confirmed check', () => {
    const r = settlementReview(draft(), { question: CORE_Q, rule: CORE_RULE });
    expect(r.blocking).toEqual([expect.stringMatching(/^wrong economic indicator: /)]);
    const october = (t: string) => t.replace('November 2026', 'October 2026');
    expect(settlementReview(draft(), { question: october(cpi.question), rule: october(HEADLINE_RULE) }).blocking)
      .toEqual([expect.stringMatching(/^wrong reference period: the source reports 2026-11, the draft settles on 2026-10/)]);
    // Only the rule edited: the wording now names two periods. Unclear, not a confirmed contradiction: a warning.
    const mixed = settlementReview(draft(), { rule: october(HEADLINE_RULE) });
    expect(mixed.blocking).toEqual([]);
    expect(mixed.warnings).toContain('incomplete evidence: the edited wording names more than one measured period');
  });

  it('timing conflicts cannot be edited away (times are not editable)', () => {
    const stored = draft({ scheduledPublication: '2026-12-10T12:40:00Z' });
    expect(settlementReview(stored, { question: cpi.question }).blocking).toEqual([expect.stringMatching(/^result exposed while trading is open/)]);
  });

  it('an edited price draft drops the stored oracle-term clash (the route checks the new wording) but keeps an incompatible source', () => {
    const stored = draft({}, { kind: 'price', evidence: { quality: { hardRejections: [
      'settlement: X or social posts can never settle a market', 'settlement: the rule names Coinbase but the oracle reads CoinGecko',
    ] } } as never });
    expect(settlementReview(stored, { rule: 'YES if CoinGecko shows BTC at or above $100,000 at 00:00 UTC on December 31, 2026.' }).blocking)
      .toEqual(['incompatible settlement source: X or social posts can never settle a market']);
  });
});
