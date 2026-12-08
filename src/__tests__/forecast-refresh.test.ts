import { readFileSync } from 'node:fs';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(), getSignals: vi.fn(), storeSignal: vi.fn(), generateAnalysis: vi.fn(), loadMarketContext: vi.fn(),
  grokSearch: vi.fn(), generate: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ getSql: () => mocks.query }));
vi.mock('@/lib/signal-intelligence/repository', () => ({ getSignals: mocks.getSignals, storeSignal: mocks.storeSignal }));
vi.mock('@/lib/gemini', () => ({ generateAnalysis: mocks.generateAnalysis }));
vi.mock('@/lib/coingecko', () => ({ fetchCryptoMarkets: vi.fn(), fetchFreshCryptoPrices: vi.fn() }));
vi.mock('@/lib/apifootball', () => ({ fetchFixtureById: vi.fn() }));
vi.mock('@/lib/market-context', () => ({ loadMarketContext: mocks.loadMarketContext }));
vi.mock('@/lib/xai', async (orig) => ({ ...(await orig<typeof import('@/lib/xai')>()), grokSearch: mocks.grokSearch }));

import { generateMarketSignals } from '@/lib/signal-intelligence/generation';
import { refreshSettings } from '@/lib/signal-intelligence/flags';
import { validateAnalysis } from '@/lib/signal-intelligence/audit';

const now = () => Math.floor(Date.now() / 1000);
const BRIEF = { settlementSource: { name: 'BLS', status: 'scheduled', detail: 'CPI due', urls: [] }, scheduledDate: { value: '2026-12-12', detail: 'release', urls: [] },
  latestFacts: [{ fact: 'Core CPI 0.3%', date: '2026-11-13', urls: [] }], baseRate: { description: 'half', estimate: 0.45, urls: [] }, caveats: [], marketExpectations: [] };
const evidence = (accessedAt: string) => ({ kind: 'event-evidence', brief: BRIEF, citations: [{ url: 'https://www.bls.gov/cpi/', title: null, kind: 'web' }], model: 'm', responseId: null, accessedAt, searched: ['x', 'web'] });
const ctx = () => ({ marketId: '0xabc', generation: 'v2_1', question: 'Will CPI print above 0.3%?', category: 'ECONOMICS', closesAt: now() + 86400, tradingCutoff: now() + 80000,
  isOpen: true, rules: 'BLS', sourceName: 'BLS', sourceUrl: null, ifUnclear: null, marketYesPrice: null, aiMedian: 0.5 });
const analysis = (p: number) => ({ probability: p, confidence: 60, confidenceRange: [p - 10, p + 10], keyFactors: ['a'], riskFactors: ['b'],
  get provenance() { return { provider: 'xAI', model: 'grok-test', version: 'grok-test', versionSource: 'provider-model-id', raw: '{"summary":"x"}', generatedAt: new Date(Date.now() + 50).toISOString() }; } });
const OLD = '2026-12-01T00:00:00.000Z';
const NEW = '2026-12-05T00:00:00.000Z';
const prior = (style: string, at: string) => ({ id: `sig-${style}-${at}`, agentId: `${style}-0123456789abcdef`, snapshot: evidence(at) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('ENABLE_EVENT_FORECASTS', 'true'); vi.stubEnv('XAI_API_KEY', 'test-only'); vi.stubEnv('GROQ_API_KEY', ''); vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('EVENT_FORECAST_REFRESH_HOURS', '12');
  mocks.query.mockResolvedValue([{ market_id: '0xabc', question: 'q', category: 'ECONOMICS', analysis_json: { xIntent: {} }, resolution_time: now() + 86400 }]);
  mocks.loadMarketContext.mockResolvedValue(ctx());
  mocks.grokSearch.mockResolvedValue({ text: JSON.stringify(BRIEF), citations: [{ url: 'https://www.bls.gov/cpi/', title: 'BLS', kind: 'web' }], model: 'grok-test', responseId: 'r2', usage: null });
  mocks.generateAnalysis.mockResolvedValueOnce(analysis(35)).mockResolvedValueOnce(analysis(65)).mockResolvedValueOnce(analysis(45));
});
afterEach(() => vi.unstubAllEnvs());

describe('refresh settings', () => {
  it('is off unless the hours are a positive number and event forecasts are on', () => {
    vi.stubEnv('EVENT_FORECAST_REFRESH_HOURS', '');
    expect(refreshSettings()).toBeNull();
    vi.stubEnv('EVENT_FORECAST_REFRESH_HOURS', '0');
    expect(refreshSettings()).toBeNull();
    vi.stubEnv('EVENT_FORECAST_REFRESH_HOURS', 'abc');
    expect(refreshSettings()).toBeNull();
    vi.stubEnv('EVENT_FORECAST_REFRESH_HOURS', '12');
    expect(refreshSettings()).toEqual({ hours: 12, maxRefreshes: 3 });
    vi.stubEnv('EVENT_FORECAST_MAX_REFRESHES', '5');
    expect(refreshSettings()).toEqual({ hours: 12, maxRefreshes: 5 });
    vi.stubEnv('ENABLE_EVENT_FORECASTS', 'false');
    expect(refreshSettings()).toBeNull();
  });
});

describe('revision generation', () => {
  it('searches once and links each new signal to that agent\'s latest signal, keeping the agent id', async () => {
    mocks.getSignals.mockResolvedValue([prior('base-rate', OLD), prior('inside-view', OLD), prior('red-team', OLD)]);
    const results = await generateMarketSignals('0xabc', { revision: true });
    expect(results.every(r => r.status === 'recorded')).toBe(true);
    expect(mocks.grokSearch).toHaveBeenCalledTimes(1);
    expect(mocks.generateAnalysis).toHaveBeenCalledTimes(3);
    for (const call of mocks.generateAnalysis.mock.calls) expect(call[3]).toEqual({ search: false });
    expect(mocks.storeSignal).toHaveBeenCalledTimes(3);
    const stored = mocks.storeSignal.mock.calls.map(([agent, signal]) => ({ agent: agent.id, signal }));
    expect(stored.map(s => s.agent)).toEqual(['base-rate-0123456789abcdef', 'inside-view-0123456789abcdef', 'red-team-0123456789abcdef']);
    expect(stored.map(s => s.signal.previousSignalId)).toEqual([`sig-base-rate-${OLD}`, `sig-inside-view-${OLD}`, `sig-red-team-${OLD}`]);
    for (const { signal } of stored) {
      expect(signal.snapshot.kind).toBe('event-evidence');
      expect(signal.snapshot.accessedAt > NEW).toBe(true);
      expect(() => validateAnalysis(signal)).not.toThrow();
    }
  });

  it('resumes a half refresh: reuses the newest stored brief and only runs the agents still on the old one', async () => {
    mocks.getSignals.mockResolvedValue([prior('base-rate', NEW), prior('inside-view', OLD), prior('red-team', OLD)]);
    const results = await generateMarketSignals('0xabc', { revision: true });
    expect(results.map(r => r.status)).toEqual(['already recorded', 'recorded', 'recorded']);
    expect(mocks.grokSearch).not.toHaveBeenCalled();
    expect(mocks.generateAnalysis).toHaveBeenCalledTimes(2);
    expect(mocks.storeSignal.mock.calls.map(([, s]) => s.snapshotAt)).toEqual([NEW, NEW]);
    expect(mocks.storeSignal.mock.calls.map(([, s]) => s.previousSignalId)).toEqual([`sig-inside-view-${OLD}`, `sig-red-team-${OLD}`]);
  });

  it('reads the brief out of a snapshot wrapped with live citations', async () => {
    mocks.getSignals.mockResolvedValue([{ ...prior('base-rate', NEW), snapshot: { data: evidence(NEW), liveEvidence: [] } }, prior('inside-view', OLD), prior('red-team', OLD)]);
    await generateMarketSignals('0xabc', { revision: true });
    expect(mocks.grokSearch).not.toHaveBeenCalled();
  });

  it('does nothing once every agent is on the same brief and the caller did not ask for a revision', async () => {
    mocks.getSignals.mockResolvedValue([prior('base-rate', NEW), prior('inside-view', NEW), prior('red-team', NEW)]);
    const results = await generateMarketSignals('0xabc');
    expect(results.every(r => r.status === 'already recorded')).toBe(true);
    expect(mocks.grokSearch).not.toHaveBeenCalled();
    expect(mocks.storeSignal).not.toHaveBeenCalled();
  });

  it('refuses a revision without a first forecast, with the flag off, or past the trading cutoff', async () => {
    mocks.getSignals.mockResolvedValue([prior('base-rate', OLD)]);
    await expect(generateMarketSignals('0xabc', { revision: true })).rejects.toThrow('initial forecast');
    expect(mocks.grokSearch).not.toHaveBeenCalled();
    mocks.getSignals.mockResolvedValue([prior('base-rate', OLD), prior('inside-view', OLD), prior('red-team', OLD)]);
    mocks.loadMarketContext.mockResolvedValue({ ...ctx(), tradingCutoff: now() - 5 });
    await expect(generateMarketSignals('0xabc', { revision: true })).rejects.toThrow();
    mocks.loadMarketContext.mockResolvedValue(ctx());
    vi.stubEnv('ENABLE_EVENT_FORECASTS', 'false');
    await expect(generateMarketSignals('0xabc', { revision: true })).rejects.toThrow('Event forecasts');
    expect(mocks.storeSignal).not.toHaveBeenCalled();
  });

  it('a failed agent leaves the stored ones intact and nothing else is written', async () => {
    mocks.getSignals.mockResolvedValue([prior('base-rate', OLD), prior('inside-view', OLD), prior('red-team', OLD)]);
    mocks.generateAnalysis.mockReset().mockResolvedValueOnce(analysis(35)).mockRejectedValueOnce(new Error('provider down'));
    await expect(generateMarketSignals('0xabc', { revision: true })).rejects.toThrow('provider down');
    expect(mocks.storeSignal).toHaveBeenCalledTimes(1);
  });
});

describe('migration 015', () => {
  const sql = readFileSync('db/migrations/015_signal_revisions.sql', 'utf8');
  it('drops the unnamed 001 unique constraint by its default name and adds the two partial indexes, idempotently', () => {
    expect(readFileSync('db/migrations/001_signal_intelligence.sql', 'utf8')).toMatch(/unique \(market_id, agent_id\)/);
    expect(sql).toMatch(/drop constraint if exists ai_signals_market_id_agent_id_key/);
    expect(sql).toMatch(/create unique index if not exists \w+ on ai_signals \(market_id, agent_id\) where previous_signal_id is null/);
    expect(sql).toMatch(/create unique index if not exists \w+ on ai_signals \(previous_signal_id\) where previous_signal_id is not null/);
  });
  it('is mirrored in schema.ts and the migrate script', () => {
    expect(readFileSync('src/lib/signal-intelligence/schema.ts', 'utf8')).toMatch(/where previous_signal_id is not null/);
    expect(readFileSync('src/lib/signal-intelligence/schema.ts', 'utf8')).not.toMatch(/unique \(market_id, agent_id\)/);
    expect(readFileSync('scripts/migrate-signals.mjs', 'utf8')).toContain('015_signal_revisions.sql');
  });
});
