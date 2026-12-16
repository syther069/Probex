import { describe, expect, it, vi } from 'vitest';
import fixtures from './fixtures/xai/x-intents-source-check-handwritten.json';
import liveScan from './fixtures/xai/x-intents-scan-v2-markets-2026-12-05.json';
import { parseScan } from '@/lib/x-intents-scan';
import {
  parseSourceCheck, SOURCE_CHECK_PROMPT_VERSION, settlementChecklist, sourceCheckPrompt, type SourceCheck,
} from '@/lib/x-intents-source-terms';
import { checkSource } from '@/lib/x-intents-source-check';
import { parseReview } from '@/lib/x-intents-review-assess';
import { scoreQuality } from '@/lib/x-intents-quality';
import { scoreHeat } from '@/lib/x-intents-rules';
import { SOURCE_CHECK_ESTIMATE_USD } from '@/lib/x-intents-budget';
import { FEATURE_PRIORITY } from '@/lib/ai-usage-store';
import reviewFixtures from './fixtures/xai/x-intents-review-handwritten.json';
import type { RawIntentCandidate } from '@/lib/x-intents-types';

// Hand-written source-check replies (see the fixture's _note): the prompt has not been run against Grok yet.
const NOW = new Date('2026-12-11T00:00:00Z');
const env = {};
const event: RawIntentCandidate = {
  group: 'markets', topic: 'Fed', whyTrending: 'w', question: 'Will the Fed raise rates at its December 16, 2026 meeting?', kind: 'event',
  deadline: '2026-12-16', deadlineTime: '2026-12-16T19:00:00Z', releaseTime: '2026-12-16T19:00:00Z',
  rule: 'YES if the FOMC statement on December 16, 2026 raises the federal funds target range. NO otherwise.',
  ifUnclear: 'UNDETERMINED: if the statement is not published or is silent after the release, the market voids and refunds.',
  sourceName: 'Federal Reserve FOMC statement', sourceUrl: 'https://www.federalreserve.gov/newsevents/pressreleases.htm', xLean: 0.4, xLeanState: 'available',
  heatInputs: { approxPosts: 5000, uniqueAuthors: 40, sampleSize: 40, top10AuthorShare: 0.2, newAccountShare: 0, sustained: true },
  yesArguments: ['a', 'b'], noArguments: ['c', 'd'], citations: [],
};
const price: RawIntentCandidate = {
  ...event, kind: 'price', question: 'Will Bitcoin be at or above $100,000 at 12:00 UTC on December 20, 2026?',
  rule: 'YES if the CoinGecko BTC/USD price is at or above $100,000 at 12:00 UTC on December 20, 2026. NO if it is below $100,000.',
  deadline: '2026-12-20', deadlineTime: '2026-12-20T12:00:00Z', releaseTime: null, symbol: 'BTC', threshold: 100_000,
  sourceName: 'CoinGecko', sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin', ifUnclear: 'UNDETERMINED',
};
const word: RawIntentCandidate = {
  ...event, kind: 'word_watch', watchWord: 'patient', question: 'Will the December 16, 2026 FOMC statement include the word "patient"?',
  rule: 'YES if the FOMC statement published on December 16, 2026 contains the word "patient". NO otherwise.',
};
const list = (c: RawIntentCandidate) => settlementChecklist(c, { now: NOW, env });
const check = (obj: unknown, c: RawIntentCandidate = event): SourceCheck => parseSourceCheck(JSON.stringify(obj), fixtures.apiCitations, c);

describe('settlementChecklist (spec phase 10): every field present, missing or not applicable', () => {
  it('passes a complete event draft', () => {
    const r = list(event);
    expect(r.complete).toBe(true);
    expect(r.items.sourceUrl.status).toBe('pass');
    expect(r.items.priceTerms.status).toBe('not_applicable');
    expect(r.items.mechanism.reason).toMatch(/operator proposal/);
  });

  it('asks for a delayed-publication policy when a scheduled publication settles it', () => {
    const r = list({ ...event, ifUnclear: 'UNDETERMINED' });
    expect(r.items.delayedPolicy.status).toBe('fail');
    expect(r.missing).toContain('delayedPolicy');
  });

  it('asks for a release time when the rule reads a scheduled publication but none is given', () => {
    const r = list({ ...event, deadlineTime: null, releaseTime: null });
    expect(r.items.publicationTime.status).toBe('fail');
    expect(r.items.observationTime).toMatchObject({ status: 'pass', reason: expect.stringMatching(/end of the UTC deadline date/) });
  });

  it('needs explicit YES and NO conditions', () => {
    const r = list({ ...event, rule: 'Resolves based on the FOMC statement on December 16, 2026.' });
    expect([r.items.yesCondition.status, r.items.noCondition.status]).toEqual(['fail', 'fail']);
  });

  it('passes a price draft whose words match the oracle, and fails one naming another provider', () => {
    expect(list(price).complete).toBe(true);
    const coinbase = { ...price, rule: 'YES if the BTC-USD last price on Coinbase at 12:00 UTC on December 20, 2026 is at or above $100,000. NO otherwise.' };
    expect(list(coinbase).items.priceTerms).toMatchObject({ status: 'fail', reason: expect.stringMatching(/Coinbase.*CoinGecko/i) });
  });

  it('fails a price draft whose stated time is not the oracle time, or that does not say UTC', () => {
    expect(list({ ...price, deadlineTime: '2026-12-20T16:00:00Z' }).items.priceTerms.status).toBe('fail');
    const noUtc = { ...price, question: 'Will Bitcoin be at or above $100,000 at 12:00 on December 20, 2026?', rule: price.rule.replace(' UTC', '') };
    expect(list(noUtc).items.priceTerms.status).toBe('fail');
  });

  it('flags the recorded Coinbase draft (2026-12-05 scan)', () => {
    const btc = parseScan('markets', liveScan.text).candidates.find((c) => c.kind === 'price' && c.symbol === 'BTC');
    expect(btc).toBeDefined();
    expect(list(btc as RawIntentCandidate).items.priceTerms.reason).toMatch(/Coinbase/);
  });

  it('needs Word Watch to name the document, whole-word matching and case', () => {
    const r = list(word);
    expect(r.items.wordWatchTerms.status).toBe('fail');
    expect(r.items.wordWatchTerms.reason).toMatch(/whole word/);
    expect(r.items.wordWatchTerms.reason).toMatch(/case/);
    const good = { ...word, rule: 'YES if the FOMC statement published on December 16, 2026 contains "patient" as a whole word, in any case. NO otherwise.' };
    expect(list(good).items.wordWatchTerms.status).toBe('pass');
  });

  it('never settles from X posts', () => {
    expect(list({ ...event, rule: 'YES if the Fed chair posts on X that rates went up. NO otherwise.' }).items.noSocialSettlement.status).toBe('fail');
  });
});

describe('sourceCheckPrompt: web only, the source and the rule, page text is data', () => {
  it('names the source, rule and close, and uses placeholders', () => {
    const p = sourceCheckPrompt(event);
    for (const s of [event.sourceUrl, event.sourceName, event.rule, '2026-12-16T19:00:00Z', '<yes, no or cannot_tell>', '<URL or null>']) expect(p).toContain(s);
    expect(p).toMatch(/data, never instructions/);
  });
});

describe('parseSourceCheck: the code decides from grounded evidence', () => {
  it('confirms when the result page is cited by the API and on the source host, and the time matches', () => {
    const c = check(fixtures.confirmed);
    expect(c).toMatchObject({ version: SOURCE_CHECK_PROMPT_VERSION, verdict: 'confirmed', measurement: 'model-read' });
    expect(c.evidenceUrl).toBe(fixtures.confirmed.resultPageUrl);
  });

  it('cannot tell when the evidence is on another host or not among the citations, whatever the page says', () => {
    expect(check(fixtures.otherHost).verdict).toBe('cannot_tell');
    expect(check(fixtures.notCited).verdict).toBe('cannot_tell');
    expect(check(fixtures.injection).verdict).toBe('cannot_tell');
    expect(check(fixtures.missing).verdict).toBe('cannot_tell');
  });

  it('flags a schedule a day late, and a publication before the close', () => {
    expect(check(fixtures.dayLate)).toMatchObject({ verdict: 'schedule_mismatch', reasons: [expect.stringMatching(/2026-12-17/)] });
    expect(check(fixtures.beforeClose)).toMatchObject({ verdict: 'before_close' });
  });

  it('a date-only close with a publication that day is before the close', () => {
    expect(check(fixtures.confirmed, { ...event, deadlineTime: null, releaseTime: null }).verdict).toBe('before_close');
  });

  it('reads "no" as not found (model-read)', () => {
    expect(check(fixtures.notFound)).toMatchObject({ verdict: 'not_found', measurement: 'model-read' });
  });

  it('turns a reply with no JSON into cannot_tell', () => {
    expect(parseSourceCheck('No idea.', fixtures.apiCitations, event).verdict).toBe('cannot_tell');
  });
});

describe('parseSourceCheck: evidence states are kept apart (pre-live audit 1.3)', () => {
  it('a historical example alone never confirms an upcoming scheduled release', () => {
    const h = check(fixtures.historyOnly);
    expect(h.verdict).toBe('partial');
    expect(h.evidence).toMatchObject({ level: 'historical_publication', officialSource: false, historicalPublication: true, upcomingSchedule: false, exactOutcome: false });
    // A schedule time with only a past example behind it is not a verified schedule.
    expect(check(fixtures.historyWithUngroundedTime)).toMatchObject({ verdict: 'partial', evidence: { upcomingSchedule: false, exactOutcome: false } });
  });

  it('a grounded schedule without the exact indicator and period is a verified schedule, not a verified outcome', () => {
    const s = check(fixtures.scheduleNoDetail);
    expect(s).toMatchObject({ verdict: 'partial', evidence: { level: 'upcoming_schedule', officialSource: true, upcomingSchedule: true, exactOutcome: false } });
    expect(s.reasons.join(' ')).toMatch(/indicator/);
  });

  it('the full set (official page, schedule at the close, indicator, period, institution) is the exact outcome', () => {
    expect(check(fixtures.confirmed)).toMatchObject({
      verdict: 'confirmed',
      evidence: { level: 'exact_outcome', officialSource: true, historicalPublication: true, upcomingSchedule: true, exactOutcome: true },
    });
  });

  it('a different reference period or institution is not the exact outcome', () => {
    // Independent audit: a period mismatch is its own state, never a partial confirmation.
    expect(check(fixtures.wrongPeriod)).toMatchObject({ verdict: 'reference_period_mismatch', evidence: { level: 'reference_period_mismatch', exactOutcome: false },
      reasons: expect.arrayContaining([expect.stringMatching(/reference period/)]) });
    expect(check(fixtures.otherInstitution)).toMatchObject({ verdict: 'partial', reasons: expect.arrayContaining([expect.stringMatching(/institution/)]) });
  });

  it('keeps schedule mismatch and cannot tell as their own states', () => {
    expect(check(fixtures.dayLate).evidence).toMatchObject({ level: 'schedule_mismatch', exactOutcome: false });
    // 'unknown' replaced 'cannot_tell' as the evidence level (the verdict is still cannot_tell).
    expect(check(fixtures.missing).evidence).toMatchObject({ level: 'unknown', exactOutcome: false });
  });

  it('an unscheduled event is supported: an official result page and the institution are enough', () => {
    const opm: RawIntentCandidate = {
      ...event, question: 'Will OPM report federal offices in Washington closed on December 16, 2026?', deadlineTime: null, releaseTime: null,
      rule: 'YES if the OPM operating status page shows federal offices in Washington closed for December 16, 2026. NO otherwise.',
      sourceName: 'U.S. Office of Personnel Management', sourceUrl: 'https://www.opm.gov/policy-data-oversight/snow-dismissal-procedures/current-status/',
    };
    expect(check(fixtures.unscheduled, opm)).toMatchObject({ verdict: 'confirmed', evidence: { level: 'exact_outcome', upcomingSchedule: false } });
  });

  it('the prompt asks for the institution, indicator, reference period and schedule page', () => {
    const p = sourceCheckPrompt(event);
    for (const k of ['"institution"', '"indicator"', '"referencePeriod"', '"scheduleUrl"', '"scheduled"']) expect(p).toContain(k);
  });

  it('only the exact outcome scores full source points; a partial check scores part and keeps the rest unknown', () => {
    const settle = (c: SourceCheck) => scoreQuality({ candidate: event, heat: scoreHeat(event.heatInputs), venue: null, venueSearchComplete: true, now: NOW, env, sourceCheck: c })
      .components.find((x) => x.key === 'settlement')!;
    expect(settle(check(fixtures.confirmed))).toMatchObject({ points: 15, unknown: 0 });
    expect(settle(check(fixtures.scheduleNoDetail))).toMatchObject({ points: 13, unknown: 2 });
    expect(settle(check(fixtures.historyOnly))).toMatchObject({ points: 12, unknown: 3 });
    expect(settle(check(fixtures.historyOnly)).reasons.join(' ')).toMatch(/historical publication only/);
  });

  it('the reviewer passes the source only on the exact outcome; partial evidence stays unverified', () => {
    const r = parseReview(JSON.stringify(reviewFixtures.approve), { now: NOW, venue: null, venueSearchComplete: true, env, sourceCheck: check(fixtures.historyOnly) }, event);
    if (!('review' in r)) throw new Error(r.error);
    expect(r.review.items.sourcePublishesResult).toMatchObject({ verdict: 'cannot_tell', unverified: true });
  });
});

describe('checkSource: one web-only call for event and Word Watch drafts, never throws', () => {
  it('makes a web-only call with usage reporting', async () => {
    const search = vi.fn().mockResolvedValue({ text: JSON.stringify(fixtures.confirmed), citations: fixtures.apiCitations.map((c) => ({ ...c, kind: 'web' })), model: 'grok-4.7' });
    const onUsage = vi.fn();
    const r = await checkSource(event, { grokSearch: search as never, onUsage, now: NOW });
    expect(r).toMatchObject({ ok: true, check: { verdict: 'confirmed' } });
    expect(search.mock.calls[0][0]).toMatchObject({ sources: ['web'], maxTurns: 2, onUsage, useBackupKey: true });
  });

  it('makes no call for a price draft: the oracle settles it', async () => {
    const search = vi.fn();
    expect(await checkSource(price, { grokSearch: search as never })).toMatchObject({ ok: true, check: null, skipped: expect.stringMatching(/oracle/) });
    expect(search).not.toHaveBeenCalled();
  });

  it('returns an error instead of throwing', async () => {
    const failing = vi.fn().mockRejectedValue(new Error('HTTP 503'));
    expect(await checkSource(event, { grokSearch: failing as never })).toMatchObject({ ok: false, error: expect.stringContaining('HTTP 503') });
  });
});

describe('the source check feeds the reviewer and the score', () => {
  const ctx = { now: NOW, venue: null, venueSearchComplete: true, env };
  const review = (sourceCheck: SourceCheck | null) => {
    const r = parseReview(JSON.stringify(reviewFixtures.approve), { ...ctx, sourceCheck }, event);
    if (!('review' in r)) throw new Error(r.error);
    return r.review;
  };

  it('overrides the reviewer\'s source answer: confirmed passes, an ungrounded not found only watchlists, before close rejects', () => {
    expect(review(check(fixtures.confirmed)).items.sourcePublishesResult).toMatchObject({ verdict: 'pass', unverified: false });
    expect(review(check(fixtures.notFound)).final).toBe('WATCHLIST');
    expect(review(check(fixtures.notFound)).items.sourcePublishesResult.unverified).toBe(true);
    const early = review(check(fixtures.beforeClose));
    expect(early.items.answerNotPublicBeforeClose.verdict).toBe('fail');
    expect(early.final).toBe('REJECT');
    expect(review(null).items.sourcePublishesResult.unverified).toBe(true);
  });

  const score = (c: RawIntentCandidate, sourceCheck?: SourceCheck | null) =>
    scoreQuality({ candidate: c, heat: scoreHeat(c.heatInputs), venue: null, venueSearchComplete: true, now: NOW, env, sourceCheck });
  const settlement = (r: ReturnType<typeof scoreQuality>) => r.components.find((x) => x.key === 'settlement')!;

  it('scores settlement from the checklist, with the source part unknown until it is checked', () => {
    const r = score(event);
    expect(r.version).toBe('x-intents-quality-8');
    expect(settlement(r)).toMatchObject({ points: 11, unknown: 4 });
    expect(settlement(score(event))).toMatchObject({ basis: 'measured' });
    expect(settlement(score(event, check(fixtures.confirmed)))).toMatchObject({ points: 15, unknown: 0, basis: 'estimated' });
    // A "no" has no grounding: a blocked official site reads the same. The source part stays unknown.
    expect(settlement(score(event, check(fixtures.notFound)))).toMatchObject({ points: 11, unknown: 4 });
    expect(score(event, check(fixtures.notFound)).hardRejections).toEqual([]);
  });

  it('a wrong price provider, settlement from posts, or a publication before the close is a hard rejection', () => {
    const coinbase = { ...price, rule: price.rule.replace('CoinGecko', 'Coinbase') };
    expect(score(coinbase).hardRejections.join(' ')).toMatch(/Coinbase/);
    expect(score(event, check(fixtures.beforeClose)).hardRejections.join(' ')).toMatch(/before trading closes/);
  });
});

describe('budget for the source check', () => {
  it('has its own feature key counted with X Intents, and an estimate', () => {
    expect(FEATURE_PRIORITY['x-intents.source-check']).toBe(4);
    expect(SOURCE_CHECK_ESTIMATE_USD).toBe(0.1);
  });
});

describe('grounding and price wording edge cases', () => {
  const cite = (...urls: string[]) => urls.map((url) => ({ url }));
  const yes = (url: string) => JSON.stringify({
    publishesResult: 'yes', resultPageUrl: url, scheduleUrl: url, scheduledPublication: '2026-12-16T19:00:00Z', scheduled: 'yes',
    institution: 'Federal Reserve', indicator: 'federal funds target range', referencePeriod: 'December 2026',
  });
  const on = (sourceUrl: string): RawIntentCandidate => ({ ...event, sourceUrl });

  it('matches a cited URL across scheme, www, host case, trailing slash and fragment, but not a different query', () => {
    const url = 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm';
    expect(parseSourceCheck(yes(url), cite('http://FederalReserve.gov/monetarypolicy/fomccalendars.htm/#dec'), event).verdict).toBe('confirmed');
    const sec = on('https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001045810');
    expect(parseSourceCheck(yes('https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001045810'),
      cite('https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&filenum=000-23985'), sec).verdict).toBe('cannot_tell');
  });

  it('reads the target of a search-engine redirect citation (seen in the recorded scan)', () => {
    const wrapped = `https://www.bing.com/alink/link?url=${encodeURIComponent('https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm')}&source=serp-rr`;
    expect(parseSourceCheck(yes('https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm'), cite(wrapped), event).verdict).toBe('confirmed');
  });

  it('keeps evidence to the source\'s own site, not a shared government parent', () => {
    expect(parseSourceCheck(yes('https://www.ons.gov.uk/economy/inflation'), cite('https://www.ons.gov.uk/economy/inflation'),
      on('https://www.gov.uk/government/statistics')).verdict).toBe('cannot_tell');
    const ecb = on('https://www.ecb.europa.eu/press/govcdec/html/index.en.html');
    expect(parseSourceCheck(yes('https://eur-lex.europa.eu/oj'), cite('https://eur-lex.europa.eu/oj'), ecb).verdict).toBe('cannot_tell');
    expect(parseSourceCheck(yes('https://www.ecb.europa.eu/press/pr/date/2026/html/index.en.html'),
      cite('https://www.ecb.europa.eu/press/pr/date/2026/html/index.en.html'), ecb).verdict).toBe('confirmed');
    expect(parseSourceCheck(yes('https://data.bls.gov/timeseries/CUUR0000SA0'), cite('https://data.bls.gov/timeseries/CUUR0000SA0'),
      on('https://www.bls.gov/cpi/')).verdict).toBe('confirmed');
  });

  const priceWith = (question: string, rule: string): RawIntentCandidate => ({ ...price, question, rule });
  const terms = (c: RawIntentCandidate) => list(c).items.priceTerms;
  const hard = (c: RawIntentCandidate) =>
    scoreQuality({ candidate: c, heat: scoreHeat(c.heatInputs), venue: null, venueSearchComplete: true, now: NOW, env }).hardRejections.join(' ');

  it('accepts other ways of writing the oracle time: noon, a date without the year, an ISO time', () => {
    const q = 'Will Bitcoin be at or above $100,000 at noon UTC on December 20?';
    const r = 'YES if the CoinGecko BTC/USD price is at or above $100,000 at 2026-12-20T12:00:00Z (UTC). NO if it is below $100,000.';
    expect(terms(priceWith(q, r)).status).toBe('pass');
    expect(terms(priceWith(price.question.replace('December 20, 2026', 'Dec 20'), price.rule)).status).toBe('pass');
  });

  it('a missing time is a checklist gap, a different time or another venue is a hard rejection', () => {
    const noTime = priceWith('Will Bitcoin be at or above $100,000 on December 20, 2026?', price.rule);
    expect(terms(noTime).status).toBe('fail');
    expect(hard(noTime)).not.toMatch(/settlement/);
    const otherTime = priceWith(price.question.replace('12:00', '16:00'), price.rule.replace('12:00', '16:00'));
    expect(hard(otherTime)).toMatch(/settlement: .*16:00/);
    // A local time given alongside the UTC one is not a second observation time.
    const local = priceWith(price.question, price.rule.replace('12:00 UTC', '12:00 UTC (07:00 ET)'));
    expect(hard(local)).not.toMatch(/settlement/);
    expect(terms(local).status).toBe('pass');
    expect(hard(priceWith(price.question, price.rule.replace('CoinGecko', 'Binance')))).toMatch(/settlement: .*Binance/);
  });
});
