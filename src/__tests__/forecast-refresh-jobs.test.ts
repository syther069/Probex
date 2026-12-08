import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn(), generate: vi.fn() }));
vi.mock('@/lib/db', () => ({ getSql: () => mocks.query }));
vi.mock('@/lib/signal-intelligence/generation', () => ({ generateMarketSignals: mocks.generate }));
import { generateScheduledSignals } from '@/lib/signal-intelligence/operations';

const texts = () => mocks.query.mock.calls.map(([strings]) => (strings as TemplateStringsArray).join('?'));
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('ENABLE_EVENT_FORECASTS', 'true'); vi.stubEnv('XAI_API_KEY', 'k'); vi.stubEnv('GROQ_API_KEY', ''); vi.stubEnv('GEMINI_API_KEY', '');
  mocks.query.mockResolvedValue([]);
});
afterEach(() => vi.unstubAllEnvs());

describe('scheduled refresh', () => {
  it('makes no refresh query when the refresh hours are unset or zero', async () => {
    await generateScheduledSignals({ deadline: Date.now() + 120_000 });
    expect(texts().some(t => t.includes('signal revisions'))).toBe(false);
    vi.stubEnv('EVENT_FORECAST_REFRESH_HOURS', '0');
    await generateScheduledSignals({ deadline: Date.now() + 120_000 });
    expect(texts().some(t => t.includes('signal revisions'))).toBe(false);
  });

  it('makes no refresh query when event forecasts are off, even with hours set', async () => {
    vi.stubEnv('ENABLE_EVENT_FORECASTS', 'false'); vi.stubEnv('EVENT_FORECAST_REFRESH_HOURS', '12');
    await generateScheduledSignals({ deadline: Date.now() + 120_000 });
    expect(texts().some(t => t.includes('signal revisions'))).toBe(false);
  });

  it('claims at most one eligible market with a lease and the eligibility rule in SQL, after normal jobs', async () => {
    vi.stubEnv('EVENT_FORECAST_REFRESH_HOURS', '12');
    await generateScheduledSignals({ deadline: Date.now() + 120_000 });
    const all = texts();
    const claimIndex = all.findIndex(t => t.includes('signal revisions'));
    const normalClaim = all.findIndex(t => t.includes("set status = 'running'"));
    expect(normalClaim).toBeGreaterThanOrEqual(0);
    expect(claimIndex).toBeGreaterThan(normalClaim);
    const claim = all[claimIndex];
    expect(claim).toMatch(/lease_token = \?/);
    expect(claim).toMatch(/limit 1/);
    expect(claim).toMatch(/skip locked/);
    expect(claim).toMatch(/status = 'complete'/);
    expect(claim).toMatch(/next_attempt_at <= now\(\)/);
    expect(claim).toMatch(/> \?\)\)/); // lead time before the trading cutoff is a bound parameter
    const values = mocks.query.mock.calls[claimIndex].slice(1);
    expect(values).toContain(12);
    expect(values).toContain(3);
    expect(values).toContain(7200); // more than 2 hours before the trading cutoff
  });

  it('refreshes the claimed market as a revision, then releases the lease', async () => {
    vi.stubEnv('EVENT_FORECAST_REFRESH_HOURS', '12');
    mocks.query.mockImplementation(async (strings: TemplateStringsArray) => {
      const t = strings.join('?');
      if (t.includes("set status = 'running'")) return [];
      if (t.includes('signal revisions')) return [{ market_id: '0xabc' }];
      return [];
    });
    mocks.generate.mockResolvedValue([{ agent: 'a', status: 'recorded' }]);
    const result = await generateScheduledSignals({ deadline: Date.now() + 120_000 });
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(mocks.generate).toHaveBeenCalledWith('0xabc', { revision: true });
    expect(result.refreshed).toEqual(['0xabc']);
    const release = texts().at(-1)!;
    expect(release).toMatch(/lease_token = null/);
    expect(release).toMatch(/status = 'complete'/);
  });

  it('on failure backs the market off, releases the lease and reports the error', async () => {
    vi.stubEnv('EVENT_FORECAST_REFRESH_HOURS', '12');
    mocks.query.mockImplementation(async (strings: TemplateStringsArray) => {
      const t = strings.join('?');
      return t.includes('signal revisions') ? [{ market_id: '0xabc' }] : [];
    });
    mocks.generate.mockRejectedValue(new Error('xAI is out of credits'));
    const result = await generateScheduledSignals({ deadline: Date.now() + 120_000 });
    expect(result.refreshFailed).toEqual([{ marketId: '0xabc', error: 'xAI is out of credits' }]);
    const release = texts().at(-1)!;
    expect(release).toMatch(/next_attempt_at = now\(\) \+ interval/);
    expect(release).toMatch(/lease_token = null/);
  });

  it('counts revision depth only over the active agent styles, newest agent per style', async () => {
    // An inactive agent (e.g. the Grok agent once XAI_API_KEY is gone) never gets revisions. Counted, it would leave
    // max_depth > min_depth for good and the "unfinished refresh" branch would re-claim the market on every run.
    vi.stubEnv('EVENT_FORECAST_REFRESH_HOURS', '12');
    await generateScheduledSignals({ deadline: Date.now() + 120_000 });
    const all = texts();
    const claimIndex = all.findIndex(t => t.includes('signal revisions'));
    expect(all[claimIndex]).toMatch(/regexp_replace\(a\.agent_id, '-\[0-9a-f\]\{16\}\$', ''\)/);
    expect(all[claimIndex]).toMatch(/= any\(\?::text\[\]\)/);
    expect(all[claimIndex]).toMatch(/distinct on \(style\)/);
    const values = mocks.query.mock.calls[claimIndex].slice(1);
    expect(values).toContainEqual(['base-rate', 'inside-view', 'red-team']);
  });

  it('bounds an unfinished refresh by the refresh cap too', async () => {
    vi.stubEnv('EVENT_FORECAST_REFRESH_HOURS', '12');
    await generateScheduledSignals({ deadline: Date.now() + 120_000 });
    const claim = texts().find(t => t.includes('signal revisions'))!;
    expect(claim).toMatch(/g\.max_depth > g\.min_depth and g\.max_depth <= \?/);
  });

  it('after a successful refresh, waits the refresh interval before the market can be claimed again', async () => {
    vi.stubEnv('EVENT_FORECAST_REFRESH_HOURS', '12');
    mocks.query.mockImplementation(async (strings: TemplateStringsArray) =>
      (strings.join('?').includes('signal revisions') ? [{ market_id: '0xabc' }] : []));
    mocks.generate.mockResolvedValue([{ agent: 'a', status: 'recorded' }]);
    await generateScheduledSignals({ deadline: Date.now() + 120_000 });
    const release = texts().at(-1)!;
    expect(release).toMatch(/next_attempt_at = now\(\) \+ \?::numeric \* interval '1 hour'/);
    expect(mocks.query.mock.calls.at(-1)!.slice(1)).toContain(12);
  });

  it('skips the refresh when the run is close to its deadline', async () => {
    vi.stubEnv('EVENT_FORECAST_REFRESH_HOURS', '12');
    await generateScheduledSignals({ deadline: Date.now() + 5_000 });
    expect(texts().some(t => t.includes('signal revisions'))).toBe(false);
  });
});
