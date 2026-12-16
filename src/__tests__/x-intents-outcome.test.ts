import { describe, expect, it } from 'vitest';
import { compareOutcomes, outcomeFromDraft, outcomeFromEvidence, periodsOf } from '@/lib/x-intents-outcome';
import { parseSourceCheck } from '@/lib/x-intents-source-terms';
import { scoreQuality } from '@/lib/x-intents-quality';
import { scoreHeat } from '@/lib/x-intents-rules';
import type { RawIntentCandidate } from '@/lib/x-intents-types';

const NOW = new Date('2026-12-01T00:00:00Z');
const BLS_RELEASE = 'https://www.bls.gov/news.release/cpi.nr0.htm';
const BLS_SCHEDULE = 'https://www.bls.gov/schedule/news_release/cpi.htm';
const cited = [{ url: BLS_RELEASE }, { url: BLS_SCHEDULE }, { url: 'https://www.bea.gov/news/schedule' }, { url: 'https://www.bea.gov/data/personal-consumption-expenditures-price-index' },
  { url: 'https://www.bea.gov/data/gdp/gross-domestic-product' }, { url: 'https://www.bls.gov/news.release/empsit.nr0.htm' }, { url: 'https://www.bls.gov/schedule/news_release/empsit.htm' },
  { url: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm' }, { url: 'https://www.federalreserve.gov/newsevents/pressreleases.htm' }];

/** Headline CPI for November 2026, released 10 December 2026 at 13:30 UTC; trading closes at the release. */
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
const check = (c: RawIntentCandidate, over: Record<string, unknown> = {}) => parseSourceCheck(reply(over), cited, c, {});

describe('independent audit reproductions (headline CPI, November 2026, 13:30 UTC)', () => {
  it('the matching evidence is the exact outcome', () => {
    expect(check(cpi)).toMatchObject({ verdict: 'confirmed', evidence: { level: 'exact_outcome', exactOutcome: true, expectedPublication: '2026-12-10T13:30:00Z' } });
  });

  it('1. evidence about core CPI is an indicator mismatch, never confirmed', () => {
    const r = check(cpi, { indicator: 'Core CPI (all items less food and energy), seasonally adjusted, month over month' });
    expect(r.verdict).toBe('indicator_mismatch');
    expect(r.evidence).toMatchObject({ level: 'indicator_mismatch', exactOutcome: false });
    expect(r.reasons.join(' ')).toMatch(/measure "core".*"headline"/);
  });

  it('2. evidence about December 2026 CPI is a reference-period mismatch: December is only the release month', () => {
    const r = check(cpi, { referencePeriod: 'December 2026' });
    expect(r.verdict).toBe('reference_period_mismatch');
    expect(r.evidence?.outcome?.draft.referencePeriod).toBe('2026-11');
    // Even when the draft names the release month without a day, that month is not the period measured.
    const monthOnly = { ...cpi, question: 'Will the November 2026 CPI, published in December 2026, rise 0.3% or more month over month?' };
    expect(outcomeFromDraft(monthOnly).referencePeriod).toBe('2026-11');
    expect(check(monthOnly, { referencePeriod: 'December 2026' }).verdict).toBe('reference_period_mismatch');
  });

  it('3. a 12:40 UTC publication against a 13:30 UTC release is before the close, a blocking conflict', () => {
    const r = check(cpi, { scheduledPublication: '2026-12-10T12:40:00Z' });
    expect(r).toMatchObject({ verdict: 'before_close', evidence: { level: 'before_close' } });
    const q = scoreQuality({ candidate: cpi, heat: scoreHeat(cpi.heatInputs), venue: null, venueSearchComplete: true, now: NOW, env: {}, sourceCheck: r });
    expect(q.hardRejections.join(' ')).toMatch(/before trading closes/);
  });

  it('a publication after the expected release, even by minutes, is a schedule mismatch (no one-hour tolerance)', () => {
    expect(check(cpi, { scheduledPublication: '2026-12-10T13:45:00Z' })).toMatchObject({ verdict: 'schedule_mismatch', reasons: [expect.stringMatching(/expects the release at 2026-12-10T13:30:00Z/)] });
    expect(check(cpi, { scheduledPublication: '2026-12-10T13:30:30Z' }).verdict).toBe('confirmed');
  });

  it('a trading cutoff before the release: a publication at the release is fine, one before the cutoff is not', () => {
    const early = { ...cpi, deadlineTime: '2026-12-10T12:00:00Z' };
    expect(check(early).verdict).toBe('confirmed');
    expect(check(early, { scheduledPublication: '2026-12-10T11:00:00Z' }).verdict).toBe('before_close');
    // After the cutoff but not at the release: the schedule does not match what the draft expects.
    expect(check(early, { scheduledPublication: '2026-12-10T12:40:00Z' }).verdict).toBe('schedule_mismatch');
  });
});

describe('structured outcomes per series', () => {
  it('CPI: headline by default, core when named, series ids read as adjustment', () => {
    expect(outcomeFromDraft(cpi)).toMatchObject({ indicator: 'cpi', institution: 'bls', measure: 'headline', change: 'mom', adjustment: 'sa', referencePeriod: '2026-11', publicationDate: '2026-12-10', threshold: 0.3, comparator: 'at_or_above', units: 'percent' });
    const core = { ...cpi, question: cpi.question.replace('US CPI', 'US core CPI'), rule: cpi.rule.replace('all items CPI', 'CPI less food and energy') };
    expect(outcomeFromDraft(core).measure).toBe('core');
    expect(outcomeFromEvidence({ institution: null, indicator: 'CUUR0000SA0', referencePeriod: 'November 2026' })).toMatchObject({ indicator: 'cpi', adjustment: 'nsa' });
  });

  it('CPI: year over year evidence for a month-over-month draft is a mismatch; an unadjusted series for an adjusted draft too', () => {
    expect(check(cpi, { indicator: 'CPI-U all items, 12-month change' }).verdict).toBe('indicator_mismatch');
    expect(check(cpi, { indicator: 'CPI-U all items, not seasonally adjusted, month over month' }).verdict).toBe('indicator_mismatch');
  });

  it('PCE: CPI evidence for a PCE draft is an indicator mismatch, PCE evidence matches', () => {
    const pce: RawIntentCandidate = {
      ...cpi, sourceName: 'U.S. Bureau of Economic Analysis', sourceUrl: 'https://www.bea.gov/data/personal-consumption-expenditures-price-index',
      question: 'Will the BEA report that the core PCE price index for November 2026 rose 0.2% or more month over month?',
      rule: 'YES if the BEA Personal Income and Outlays release published December 23, 2026 at 13:30 UTC shows the core PCE price index for November 2026 rose at or above 0.2% month over month. NO otherwise.',
      deadline: '2026-12-23', deadlineTime: '2026-12-23T13:30:00Z', releaseTime: '2026-12-23T13:30:00Z',
    };
    const bea = (indicator: string) => parseSourceCheck(reply({ institution: 'Bureau of Economic Analysis', indicator, resultPageUrl: 'https://www.bea.gov/data/personal-consumption-expenditures-price-index', scheduleUrl: 'https://www.bea.gov/news/schedule', scheduledPublication: '2026-12-23T13:30:00Z' }), cited, pce, {});
    expect(bea('core PCE price index, month over month').verdict).toBe('confirmed');
    expect(bea('core CPI, month over month').verdict).toBe('indicator_mismatch');
    expect(bea('PCE price index (headline), month over month').verdict).toBe('indicator_mismatch');
  });

  it('GDP: quarters are reference periods; the advance estimate is a vintage', () => {
    const gdp = outcomeFromDraft({ question: 'Will the BEA advance estimate show Q4 2026 GDP growth at or above 2% (annualized)?', rule: 'YES if real GDP for the fourth quarter of 2026 grew at or above 2% at a seasonally adjusted annualized rate in the advance estimate published January 28, 2027. NO otherwise.', sourceName: 'BEA' });
    expect(gdp).toMatchObject({ indicator: 'gdp', referencePeriod: '2026-Q4', vintage: 'advance', change: 'qoq_annualized', publicationDate: '2027-01-28' });
    expect(compareOutcomes(gdp, outcomeFromEvidence({ institution: 'BEA', indicator: 'GDP second estimate, annualized', referencePeriod: 'Q4 2026' }))
      .find((f) => f.field === 'vintage')).toMatchObject({ status: 'mismatch' });
    expect(compareOutcomes(gdp, outcomeFromEvidence({ institution: 'BEA', indicator: 'GDP advance estimate, annualized', referencePeriod: 'Q3 2026' }))
      .find((f) => f.field === 'referencePeriod')).toMatchObject({ status: 'mismatch' });
  });

  it('employment: payrolls and the unemployment rate are different indicators', () => {
    const jobs: RawIntentCandidate = {
      ...cpi, sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      question: 'Will the December 2026 jobs report show nonfarm payrolls up at or above 150 thousand?',
      rule: 'YES if the BLS Employment Situation release published January 8, 2027 at 13:30 UTC shows total nonfarm payroll employment for December 2026 rose at or above 150 thousand. NO otherwise.',
      deadline: '2027-01-08', deadlineTime: '2027-01-08T13:30:00Z', releaseTime: '2027-01-08T13:30:00Z',
    };
    const emp = (indicator: string, period = 'December 2026') => parseSourceCheck(reply({ indicator, referencePeriod: period, resultPageUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm', scheduleUrl: 'https://www.bls.gov/schedule/news_release/empsit.htm', scheduledPublication: '2027-01-08T13:30:00Z' }), cited, jobs, {});
    expect(outcomeFromDraft(jobs)).toMatchObject({ indicator: 'nonfarm_payrolls', referencePeriod: '2026-12', threshold: 150, units: 'thousands' });
    expect(emp('total nonfarm payroll employment').verdict).toBe('confirmed');
    expect(emp('unemployment rate').verdict).toBe('indicator_mismatch');
    expect(emp('total nonfarm payroll employment', 'November 2026').verdict).toBe('reference_period_mismatch');
  });

  it('Federal Reserve rate decision: the meeting month is the period; another institution\'s rate is a mismatch', () => {
    const fed: RawIntentCandidate = {
      ...cpi, sourceName: 'Federal Reserve FOMC statement', sourceUrl: 'https://www.federalreserve.gov/newsevents/pressreleases.htm',
      question: 'Will the FOMC raise the target range for the federal funds rate at its meeting concluding December 16, 2026?',
      rule: 'YES if the FOMC statement published December 16, 2026 at 19:00 UTC raises the upper bound of the federal funds target range. NO otherwise.',
      deadline: '2026-12-16', deadlineTime: '2026-12-16T19:00:00Z', releaseTime: '2026-12-16T19:00:00Z',
    };
    expect(outcomeFromDraft(fed)).toMatchObject({ indicator: 'fed_funds_target', institution: 'federal_reserve', referencePeriod: '2026-12', comparator: 'raise', rateBoundary: 'upper' });
    const fomc = (over: Record<string, unknown>) => parseSourceCheck(reply({ institution: 'Federal Reserve Board', indicator: 'federal funds target range', referencePeriod: 'December 2026 FOMC meeting', resultPageUrl: 'https://www.federalreserve.gov/newsevents/pressreleases.htm', scheduleUrl: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', scheduledPublication: '2026-12-16T19:00:00Z', ...over }), cited, fed, {});
    expect(fomc({}).verdict).toBe('confirmed');
    expect(fomc({ indicator: 'ECB deposit facility rate' }).verdict).toBe('indicator_mismatch');
    expect(fomc({ referencePeriod: 'January 2027 FOMC meeting' }).verdict).toBe('reference_period_mismatch');
    expect(fomc({ scheduledPublication: '2026-12-16T18:00:00Z' }).verdict).toBe('before_close');
  });

  it('Bank of England and Bank of Japan rates are read only beside their bank', () => {
    const boe = { question: 'Will the Bank of England cut Bank Rate at its February 5, 2027 meeting?', rule: 'YES if the Monetary Policy Committee announcement published February 5, 2027 at 12:00 UTC lowers Bank Rate. NO otherwise.', sourceName: 'Bank of England', releaseTime: '2027-02-05T12:00:00Z' };
    expect(outcomeFromDraft(boe)).toMatchObject({ indicator: 'boe_bank_rate', institution: 'boe', referencePeriod: '2027-02', comparator: 'cut' });
    const boj = { question: 'Will the Bank of Japan raise its short-term policy interest rate on January 22, 2027?', rule: 'YES if the BoJ statement published January 22, 2027 raises the short-term policy interest rate. NO otherwise.', sourceName: 'Bank of Japan' };
    expect(outcomeFromDraft(boj)).toMatchObject({ indicator: 'boj_policy_rate', institution: 'boj' });
    // Generic wording names neither series.
    expect(outcomeFromDraft({ question: 'Will a central bank rate rise in Brazil?', rule: 'YES if the central bank rate is raised. NO otherwise.', sourceName: 'Banco Central do Brasil' }).indicator).toBeNull();
    expect(outcomeFromDraft({ question: 'Will the Reserve Bank of India change its policy rate?', rule: 'YES if the repo policy rate changes. NO otherwise.', sourceName: 'RBI' }).indicator).toBeNull();
    // An evidence label "Bank Rate" reads as the BoE series through its institution label, and not with another bank.
    expect(outcomeFromEvidence({ institution: 'Bank of England', indicator: 'Bank Rate', referencePeriod: 'February 2027' }).indicator).toBe('boe_bank_rate');
    expect(outcomeFromEvidence({ institution: 'Reserve Bank of Australia', indicator: 'cash rate, the bank rate', referencePeriod: 'February 2027' }).indicator).toBeNull();
  });

  it('reference periods: a dated day is a publication day, a bare month is the period measured', () => {
    expect(periodsOf('CPI for November 2026, released December 10, 2026')).toMatchObject({ measured: ['2026-11'], publicationDays: ['2026-12-10'] });
    expect(periodsOf('the December 2026 release of October 2026 data')).toMatchObject({ measured: ['2026-10'], publicationMonths: ['2026-12'] });
    expect(outcomeFromDraft({ ...cpi, question: 'Will CPI for October 2026 or November 2026 rise?' }).referencePeriodAmbiguous).toBe(true);
  });

  it('a draft that names no period, or two indicators, is never confirmed exactly', () => {
    const noPeriod = { ...cpi, question: 'Will the next BLS CPI release show prices rose 0.3% or more month over month?', rule: cpi.rule.replace(/ for November 2026/g, '') };
    expect(check(noPeriod).verdict).toBe('partial');
    const two = { ...cpi, rule: `${cpi.rule} The unemployment rate is not used.` };
    expect(check(two)).toMatchObject({ verdict: 'partial', reasons: expect.arrayContaining([expect.stringMatching(/more than one indicator/)]) });
  });

  it('an unknown scheduled series matched by wording only is partial, never the exact outcome', () => {
    const filing: RawIntentCandidate = {
      ...cpi, sourceName: 'BLS', question: 'Will the BLS Business Response Survey for November 2026 be published on December 10, 2026?',
      rule: 'YES if the Business Response Survey for November 2026 is published on December 10, 2026 at 13:30 UTC. NO otherwise.',
    };
    expect(check(filing, { indicator: 'Business Response Survey' })).toMatchObject({ verdict: 'partial', reasons: expect.arrayContaining([expect.stringMatching(/wording only/)]) });
  });

  it('a Grok answer alone never verifies: without a cited official page it cannot tell', () => {
    expect(parseSourceCheck(reply(), [{ url: 'https://www.cnbc.com/cpi-preview' }], cpi, {}).verdict).toBe('cannot_tell');
  });

  it('a draft rebuilt from an older row is never upgraded: its check stays partial', () => {
    const legacy = { ...cpi, storedEvidenceGaps: ['stored before evidence version 2: release time not kept'] };
    expect(check(legacy)).toMatchObject({ verdict: 'partial', evidence: { level: 'partial', exactOutcome: false } });
  });

  it('a scheduled economic release with no stored release time cannot confirm its schedule', () => {
    expect(check({ ...cpi, releaseTime: null })).toMatchObject({ verdict: 'partial', reasons: expect.arrayContaining([expect.stringMatching(/no exact scheduled publication time/)]) });
  });
});
