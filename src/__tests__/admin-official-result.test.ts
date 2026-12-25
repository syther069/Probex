import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { readOfficialResult } from '@/lib/admin/official-result';

/** The four live testnet event markets of 25 December 2026, with the answers their official pages gave that day. */
const FED = { kind: 'event', sourceUrl: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
  question: 'Will the December 9, 2026 FOMC statement set the federal funds target range at 4.00 to 4.25 percent?',
  rule: 'YES if the FOMC statement for the December 8-9, 2026 meeting, as posted by the Federal Reserve Board, states a target range for the federal funds rate of 4 to 4-1/4 percent or 4.00 to 4.25 percent. NO if that statement states any other target range.' };
const MINUTES = { kind: 'word_watch', sourceUrl: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
  question: 'Will the December FOMC minutes use the word "restrictive"?',
  rule: 'YES if the minutes of the Federal Open Market Committee meeting of December 8-9, 2026, published on federalreserve.gov, contain the exact whole word restrictive, case-insensitive. NO if those minutes are published and do not contain that whole word.' };
const CPI = { kind: 'event', sourceUrl: 'https://www.bls.gov/cpi/',
  question: 'Will the BLS November 2026 CPI-U all-items index rise at least 0.2 percent, seasonally adjusted?',
  rule: 'YES if the BLS news release Consumer Price Index for November 2026 states that the Consumer Price Index for All Urban Consumers (CPI-U), all items, increased 0.2 percent or more on a seasonally adjusted basis in November 2026. NO if that release states a seasonally adjusted all-items increase below 0.2 percent, no change, or a decrease.' };
const PCE = { kind: 'event', sourceUrl: 'https://www.bea.gov/news/schedule',
  question: 'Will November core PCE prices rise 0.2% or more from October?',
  rule: 'YES if the U.S. Bureau of Economic Analysis news release Personal Income and Outlays, November 2026 reports that the PCE price index excluding food and energy changed by 0.2 percent or more from the preceding month. NO if that release reports a percent change from the preceding month below 0.2, including zero or a decrease.' };

const statement = (decision: string) => `<html><title>Federal Reserve Board - Federal Reserve issues FOMC statement</title><body><p>December 9, 2026</p><p>For release at 2:00 p.m. EST</p>
  <p>The Committee decided to ${decision}, in support of the Federal Reserve&#39;s dual mandate.</p></body></html>`;
const minutes = (text: string) => `<html><nav>restrictive</nav><div id="article" class="col"><h3>Minutes of the Federal Open Market Committee</h3><p>December 8&ndash;9, 2026</p><p>${text}</p></div><div id="lastUpdate">Last Update: restrictive</div></html>`;
const bea = (core: string) => `<html><title>Personal Income and Outlays, November 2026 | U.S. Bureau of Economic Analysis (BEA)</title><p>From the preceding month, the <strong>PCE price index</strong> for November increased 0.1 percent . Excluding food and energy, the PCE price index ${core}.</p>
  <p>From the same month one year ago, the PCE price index for November increased 3.8 percent . Excluding food and energy, the PCE price index increased 3.4 percent from one year ago.</p></html>`;
const bls = (values: [string, string, string][], latest = 0) => JSON.stringify({ status: 'REQUEST_SUCCEEDED', Results: { series: [{ data: values.map(([year, period, value], i) => ({ year, period, value, ...(i === latest ? { latest: 'true' } : {}) })) }] } });

const fetchMock = vi.fn();
const gives = (body: string, status = 200) => fetchMock.mockImplementation(async () => new Response(body, { status }));
beforeEach(() => { vi.stubGlobal('fetch', fetchMock); fetchMock.mockReset(); });
afterEach(() => vi.unstubAllGlobals());

describe('the Federal Reserve statement', () => {
  it('compares the range of the statement of that meeting with the range in the YES rule', async () => {
    gives(statement('raise the target range for the federal funds rate by 1/4 percentage point to 4 to 4-1/4 percent'));
    expect(await readOfficialResult(FED)).toMatchObject({ answer: 'YES', value: expect.stringContaining('4 to 4.25 percent'), sourceUrl: 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm' });
    expect(fetchMock.mock.calls[0][0]).toBe('https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm');
    gives(statement('maintain the target range for the federal funds rate at 3-3/4 to 4 percent'));
    expect(await readOfficialResult(FED)).toMatchObject({ answer: 'NO', value: expect.stringContaining('3.75 to 4 percent') });
    gives(statement('lower the target range for the federal funds rate by 1/2 percentage point, to 3&#8209;1/2 to 3&#8209;3/4 percent'));
    expect(await readOfficialResult(FED)).toMatchObject({ answer: 'NO', value: expect.stringContaining('3.5 to 3.75 percent') });
  });
  it('reads a raise, cut or hold when that is the whole question', async () => {
    const cut = { ...FED, question: 'Will the Fed cut rates at its December 8-9, 2026 meeting?', rule: 'YES if the FOMC statement for the December 8-9, 2026 meeting lowers the target range for the federal funds rate. NO otherwise.' };
    gives(statement('maintain the target range for the federal funds rate at 3-3/4 to 4 percent'));
    expect(await readOfficialResult(cut)).toMatchObject({ answer: 'NO' });
    gives(statement('lower the target range for the federal funds rate by 1/4 percentage point to 3-1/2 to 3-3/4 percent'));
    expect(await readOfficialResult(cut)).toMatchObject({ answer: 'YES' });
    expect(await readOfficialResult({ ...cut, rule: cut.rule.replace('rate. NO', 'rate by 50 basis points or more. NO') })).toBeNull();
  });
  it('cannot tell before it is published, when the page is another one, or when it reads differently', async () => {
    gives('not found', 404);
    expect(await readOfficialResult(FED)).toMatchObject({ answer: null, reason: expect.stringMatching(/not published yet/) });
    gives(statement('maintain the target range for the federal funds rate at 3-3/4 to 4 percent').replace('December 9, 2026', 'October 28, 2026'));
    expect(await readOfficialResult(FED)).toMatchObject({ answer: null });
    gives(statement('keep its policy where it is'));
    expect(await readOfficialResult(FED)).toMatchObject({ answer: null, reason: expect.stringMatching(/Read it yourself/) });
  });
  it('has no reader when the rule names no meeting, two ranges or an unknown wording', async () => {
    for (const rule of [FED.rule.replace('December 8-9, 2026', 'next'), FED.rule.replace('4.00 to 4.25', '3.75 to 4.00'), 'YES if rates feel lower. NO otherwise.']) {
      expect(await readOfficialResult({ ...FED, question: 'Will it?', rule })).toBeNull();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('a word in the Federal Reserve minutes', () => {
  it('counts the whole word in the minutes themselves, not in the page around them', async () => {
    gives(minutes('Policy was seen as Restrictive, or moderately restrictive.'));
    expect(await readOfficialResult(MINUTES)).toMatchObject({ answer: 'YES', value: expect.stringMatching(/"restrictive" appears 2 times/), sourceUrl: 'https://www.federalreserve.gov/monetarypolicy/fomcminutes20261209.htm' });
    gives(minutes('Policy was seen as unrestrictive.'));
    expect(await readOfficialResult(MINUTES)).toMatchObject({ answer: 'NO' });
  });
  it('cannot tell from a hyphenated form only, a page without the minutes, or before they are out', async () => {
    gives(minutes('A non-restrictive stance.'));
    expect(await readOfficialResult(MINUTES)).toMatchObject({ answer: null, reason: expect.stringMatching(/hyphen/) });
    gives('<html>restrictive</html>');
    expect(await readOfficialResult(MINUTES)).toMatchObject({ answer: null });
    gives('', 404);
    expect(await readOfficialResult(MINUTES)).toMatchObject({ answer: null, reason: expect.stringMatching(/not published yet/) });
  });
});

describe('Bureau of Labor Statistics figures', () => {
  it('computes the monthly change of the consumer price index as the release rounds it', async () => {
    gives(bls([['2026', 'M11', '337.196'], ['2026', 'M10', '337.476']]));
    expect(await readOfficialResult(CPI)).toMatchObject({ answer: 'NO', value: expect.stringMatching(/-0\.1 percent.*337\.196.*337\.476/), sourceUrl: 'https://data.bls.gov/timeseries/CUSR0000SA0' });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.bls.gov/publicAPI/v1/timeseries/data/CUSR0000SA0');
    gives(bls([['2026', 'M11', '338.151'], ['2026', 'M10', '337.476']]));
    expect(await readOfficialResult(CPI)).toMatchObject({ answer: 'YES', value: expect.stringMatching(/0\.2 percent/) });
  });
  it('cannot tell when the change sits on the rounding edge, or a later month is already out and may have revised it', async () => {
    gives(bls([['2026', 'M11', '100.151'], ['2026', 'M10', '100.000']]));
    expect(await readOfficialResult(CPI)).toMatchObject({ answer: null, reason: expect.stringMatching(/rounding/) });
    gives(bls([['2026', 'M12', '339.1'], ['2026', 'M11', '338.151'], ['2026', 'M10', '337.476']]));
    expect(await readOfficialResult(CPI)).toMatchObject({ answer: null, reason: expect.stringMatching(/revised/) });
  });
  it('is not published until that month is there', async () => {
    gives(bls([['2026', 'M10', '337.476'], ['2026', 'M09', '336.298']]));
    expect(await readOfficialResult(CPI)).toMatchObject({ answer: null, reason: expect.stringMatching(/not published yet/) });
  });
  it('reads the unemployment rate and the payroll change as they are published', async () => {
    const rate = { kind: 'event', sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm', question: 'Will the December 2026 unemployment rate be 4.2 percent or higher?',
      rule: 'YES if the BLS Employment Situation release for December 2026 reports an unemployment rate at or above 4.2 percent. NO if it reports a lower rate.' };
    gives(bls([['2026', 'M12', '4.2'], ['2026', 'M11', '4.0']]));
    expect(await readOfficialResult(rate)).toMatchObject({ answer: 'YES', value: expect.stringContaining('4.2 percent'), sourceUrl: 'https://data.bls.gov/timeseries/LNS14000000' });
    const jobs = { ...rate, question: 'Will December 2026 nonfarm payrolls rise by more than 75,000?', rule: 'YES if the BLS Employment Situation release for December 2026 reports that total nonfarm payroll employment rose by more than 75,000. NO otherwise.' };
    gives(bls([['2026', 'M12', '159575'], ['2026', 'M11', '159500']]));
    expect(await readOfficialResult(jobs)).toMatchObject({ answer: 'NO', value: expect.stringContaining('75,000') });
    gives(bls([['2026', 'M12', '159576'], ['2026', 'M11', '159500']]));
    expect(await readOfficialResult(jobs)).toMatchObject({ answer: 'YES' });
  });
});

describe('the Bureau of Economic Analysis release', () => {
  it('reads the monthly core figure, never the yearly one beside it', async () => {
    gives(bea('increased 0.2 percent'));
    expect(await readOfficialResult(PCE)).toMatchObject({ answer: 'YES', value: expect.stringContaining('0.2 percent'), sourceUrl: 'https://www.bea.gov/news/2026/personal-income-and-outlays-november-2026' });
    gives(bea('decreased 0.2 percent'));
    expect(await readOfficialResult(PCE)).toMatchObject({ answer: 'NO', value: expect.stringContaining('-0.2 percent') });
    gives(bea('was unchanged'));
    expect(await readOfficialResult(PCE)).toMatchObject({ answer: 'NO', value: expect.stringContaining('0 percent') });
    gives(bea('rose a little'));
    expect(await readOfficialResult(PCE)).toMatchObject({ answer: null });
  });
  it('looks for December in the next year, when it is released', async () => {
    gives('', 404);
    await readOfficialResult({ ...PCE, question: 'Will December core PCE prices rise 0.2% or more?', rule: PCE.rule.replace('November 2026', 'December 2026') });
    expect(fetchMock.mock.calls[0][0]).toBe('https://www.bea.gov/news/2027/personal-income-and-outlays-december-2026');
  });
});

describe('what is never read', () => {
  it('has no reader for other sources, price markets, a rule without one clear threshold, or another host in the market', async () => {
    const eu = { kind: 'event', sourceUrl: 'https://www.consilium.europa.eu/en/press/press-releases/', question: 'Will the Council announce sanctions?', rule: 'YES if a press release announces them. NO if not.' };
    for (const m of [eu, { ...FED, kind: 'price' }, { ...CPI, rule: CPI.rule.replace('0.2 percent or more', 'between 0.2 and 0.4 percent') }, { ...CPI, sourceUrl: 'https://bls.gov.example.com/' }, { ...PCE, rule: '' }, { ...FED, sourceUrl: null }]) {
      expect(await readOfficialResult(m as never)).toBeNull();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('lets a failed request through as an error, so the page says the source could not be read', async () => {
    fetchMock.mockRejectedValue(new Error('timeout'));
    await expect(readOfficialResult(FED)).rejects.toThrow('timeout');
    gives('busy', 503);
    await expect(readOfficialResult(PCE)).rejects.toThrow(/503/);
  });
});
