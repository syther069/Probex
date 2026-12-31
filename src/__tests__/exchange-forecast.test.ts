import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The AI forecast of a mainnet market: the pipeline of testnet, fed by the exchange, kept in the database of mainnet. */
type Asked = { network: string; text: string; values: unknown[] };
const m = vi.hoisted(() => ({
  asked: [] as { network: string; text: string; values: unknown[] }[], rows: (() => []) as (a: { network: string; text: string; values: unknown[] }) => unknown[],
  grokSearch: vi.fn(), generateAnalysis: vi.fn(), exchangeMarket: vi.fn(), loadMarketContext: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ getSql: (network = 'the single one') => {
  const run = (strings: TemplateStringsArray, ...values: unknown[]) => { const a = { network, text: strings.join('?').replace(/\s+/g, ' '), values }; m.asked.push(a); return Promise.resolve(m.rows(a)); };
  return Object.assign(run, { transaction: async (all: Promise<unknown>[]) => Promise.all(all) });
} }));
vi.mock('@/lib/gemini', () => ({ generateAnalysis: m.generateAnalysis }));
vi.mock('@/lib/market-context', () => ({ loadMarketContext: m.loadMarketContext }));
vi.mock('@/lib/exchange/server', () => ({ exchangeMarket: m.exchangeMarket }));
vi.mock('@/lib/xai', async (original) => ({ ...(await original<object>()), grokSearch: m.grokSearch }));

import { forecastDatabase } from '@/lib/exchange/database';
import { forecastProblem, makeForecast, MAINNET_FORECAST } from '@/lib/exchange/forecast';
import { readMarket } from '@/lib/exchange/types';
import { marketJson } from './fixtures/exchange';

const START = 1_800_000_000;
const market = (over: object = {}) => ({ ...readMarket(marketJson()), ...over });
const BRIEF = { settlementSource: { name: 'Source', status: 'scheduled', detail: 'Due tomorrow', urls: ['https://example.com/a'] }, scheduledDate: {}, latestFacts: [{ fact: 'A fact of today', date: null, urls: [] }], baseRate: {}, caveats: [] };
const analysis = (p: number) => ({ probability: p, confidence: 60, confidenceRange: [p - 10, p + 10], keyFactors: ['a'], riskFactors: ['b'],
  provenance: { provider: 'xAI', model: 'grok-test', version: 'grok-test', versionSource: 'provider-model-id', raw: '{"summary":"x"}', generatedAt: new Date(Date.now() + 50).toISOString() } });
const inserts = (table: string): Asked[] => m.asked.filter((a) => a.text.includes(`insert into ${table}`));

beforeEach(() => {
  vi.useFakeTimers({ now: START * 1000, toFake: ['Date'] });
  for (const [name, value] of Object.entries({ ENABLE_EVENT_FORECASTS: 'true', XAI_API_KEY: 'test-only', GROQ_API_KEY: '', GEMINI_API_KEY: '', NEXT_PUBLIC_ARC_NETWORK: 'testnet', DATABASE_URL: 'postgres://a/testnet', DATABASE_URL_TESTNET: '', DATABASE_URL_MAINNET: 'postgres://a/mainnet' })) vi.stubEnv(name, value);
  m.asked = [];
  m.rows = ({ text }) => (text.startsWith('select market_id, question') ? [{ market_id: market().id, question: market().question, category: market().category.toUpperCase(), analysis_json: {}, resolution_time: market().closeTime }] : []);
  m.grokSearch.mockReset().mockResolvedValue({ text: JSON.stringify(BRIEF), citations: [{ url: 'https://example.com/a', title: 'A', kind: 'web' }], model: 'grok-test', responseId: 'r', usage: null });
  m.generateAnalysis.mockReset().mockResolvedValueOnce(analysis(30)).mockResolvedValueOnce(analysis(60)).mockResolvedValueOnce(analysis(40));
  m.exchangeMarket.mockReset().mockResolvedValue(market()); m.loadMarketContext.mockReset();
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('where it is kept', () => {
  it('is the database of mainnet and never the one of testnet, also when somebody sets the same address twice', () => {
    expect(forecastDatabase()?.chainId).toBe(5042);
    vi.stubEnv('DATABASE_URL_MAINNET', 'postgres://a/testnet'); expect(forecastDatabase()).toBeNull();
    vi.stubEnv('DATABASE_URL_MAINNET', ''); expect(forecastDatabase()).toBeNull();
  });
});

describe('making it', () => {
  it('asks for the words of the market itself: one search, then the same three agents as on testnet', async () => {
    const made = await makeForecast(market());
    expect(made).toEqual({ recorded: 3, agents: 3 });
    expect(m.grokSearch).toHaveBeenCalledTimes(1); expect(m.generateAnalysis).toHaveBeenCalledTimes(3);
    const search = m.grokSearch.mock.calls[0][0].prompt as string;
    for (const words of [market().question, market().rule, market().ifUnclear, market().sourceName, market().sourceUrl]) expect(search).toContain(JSON.stringify(words).slice(1, -1));
    // The moment trading ends, not the close.
    expect(search).toContain(`Trading stops: ${new Date(market().tradingEnds * 1000).toISOString()}`);
    expect(m.loadMarketContext).not.toHaveBeenCalled();
  });

  it('never shows an agent the price or the orders', async () => {
    await makeForecast(market({ lastMatch: { yesCents: 77, at: START }, book: { bids: [{ cents: 76, amount: 1_000_000n }], asks: [{ cents: 78, amount: 1_000_000n }] } }));
    for (const said of [m.grokSearch.mock.calls[0][0].prompt, ...m.generateAnalysis.mock.calls.map((c) => c[0])]) expect(said).not.toMatch(/0\.7[678]|7[678]%|7[678] ?(¢|cents)/);
  });

  it('writes and reads the mainnet database only, and every row belongs to chain 5042', async () => {
    await makeForecast(market());
    expect(new Set(m.asked.map((a) => a.network))).toEqual(new Set(['mainnet']));
    expect(inserts('markets_index')).toHaveLength(1);
    expect(inserts('markets_index')[0].values).toEqual(expect.arrayContaining([market().id, market().question, 5042]));
    expect(inserts('ai_signals')).toHaveLength(3); expect(inserts('signal_scores')).toHaveLength(3);
    for (const { values } of inserts('ai_signals')) expect(values).toEqual(expect.arrayContaining([market().id, 5042]));
    expect(JSON.stringify(m.asked.map((a) => a.values))).not.toContain('5042002');
  });

  it('is made once: with all agents recorded nothing is asked and nothing is paid', async () => {
    m.rows = ({ text }) => (text.includes('from ai_signals s join signal_scores') ? ['base-rate', 'inside-view', 'red-team'].map((id) => ({ analysis: { agentId: `${id}-0123456789abcdef`, snapshot: {} }, status: 'pending' })) : []);
    expect(await makeForecast(market())).toEqual({ recorded: 0, agents: 3 });
    expect(m.grokSearch).not.toHaveBeenCalled(); expect(m.generateAnalysis).not.toHaveBeenCalled();
  });
});

describe('when it cannot be made', () => {
  it.each([
    ['trading has ended', market({ tradingEnds: START - 1 }), {}, /trading has ended/i],
    ['the market is paused or settled', market({ trading: false }), {}, /not open/i],
    ['forecasts are switched off', market(), { ENABLE_EVENT_FORECASTS: 'false' }, /ENABLE_EVENT_FORECASTS/],
    ['no AI provider is set', market(), { XAI_API_KEY: '' }, /provider/i],
    ['mainnet has no database', market(), { DATABASE_URL_MAINNET: '' }, /DATABASE_URL_MAINNET/],
  ])('%s: it says why and asks nobody', async (_, of, env, why) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v as string);
    expect(forecastProblem(of)).toMatch(why);
    await expect(makeForecast(of)).rejects.toThrow(why);
    expect(m.grokSearch).not.toHaveBeenCalled(); expect(m.asked).toEqual([]);
  });
});

describe('the answer about the agents', () => {
  const ask = async () => { const { GET } = await import('@/app/api/markets/[id]/signals/route'); return GET(new Request(`https://x.test/api/markets/${market().id}/signals?network=mainnet`), { params: Promise.resolve({ id: market().id }) }); };
  it('is an empty list without a database of mainnet, and never one from testnet', async () => {
    vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'true'); vi.stubEnv('DATABASE_URL_MAINNET', '');
    const answer = await ask();
    expect(answer.status).toBe(200); expect(await answer.json()).toEqual({ signals: [], coverage: null, anchors: [], pulse: null }); expect(m.asked).toEqual([]);
    vi.stubEnv('DATABASE_URL_MAINNET', 'postgres://a/mainnet');
    expect((await ask()).status).toBe(200); expect(new Set(m.asked.map((a) => a.network))).toEqual(new Set(['mainnet']));
  });
});

describe('the button of the console', () => {
  it('says what is asked, what it costs and that it stays, built from the server and not from the browser', async () => {
    const { payload, summary } = await MAINNET_FORECAST.prepare('mainnet', { market: market().id, question: 'something else' });
    expect(payload).toEqual({ market: market().id, question: market().question, agents: 3 });
    const said = summary.map((line) => line.join(': ')).join('\n');
    expect(said).toContain(market().question); expect(said).toMatch(/3 agents/); expect(said).toMatch(/USD/); expect(said).toMatch(/cannot be changed/);
    expect(MAINNET_FORECAST.target(payload)).toBe(`forecast:${market().id}`);
    expect(m.grokSearch).not.toHaveBeenCalled(); expect(m.generateAnalysis).not.toHaveBeenCalled();
  });
  it('refuses a market that is not there, one that has its forecast, and any other network', async () => {
    m.exchangeMarket.mockResolvedValueOnce(null);
    await expect(MAINNET_FORECAST.prepare('mainnet', { market: market().id })).rejects.toThrow(/does not know/);
    await expect(MAINNET_FORECAST.prepare('mainnet', { market: '7' })).rejects.toThrow(/market/);
    await expect(MAINNET_FORECAST.prepare('testnet', { market: market().id })).rejects.toThrow(/mainnet/);
    m.rows = ({ text }) => (text.includes('from ai_signals s join signal_scores') ? ['base-rate', 'inside-view', 'red-team'].map((id) => ({ analysis: { agentId: `${id}-0123456789abcdef`, snapshot: {} }, status: 'pending' })) : []);
    await expect(MAINNET_FORECAST.prepare('mainnet', { market: market().id })).rejects.toThrow(/already has/);
  });
  it('makes it, and says how many agents are missing when a call failed', async () => {
    const payload = { market: market().id, question: market().question, agents: 3 };
    expect(await MAINNET_FORECAST.run('mainnet', payload, async () => {})).toMatchObject({ status: 'done', message: expect.stringMatching(/3 of 3/) });
    m.generateAnalysis.mockReset().mockResolvedValueOnce(analysis(30)).mockRejectedValue(new Error('xAI is busy, key xai-abcdef123'));
    const half = await MAINNET_FORECAST.run('mainnet', payload, async () => {});
    expect(half.status).toBe('failed'); expect(half.message).toMatch(/press .* again/i); expect(half.message).not.toContain('xai-abcdef123');
  });
});
