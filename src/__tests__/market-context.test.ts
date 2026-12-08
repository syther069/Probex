import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const results: Record<string, Row[] | Error> = {};
const calls: { text: string; values: unknown[] }[] = [];
// Routes a query to a canned result by the table it reads.
vi.mock('@/lib/db', () => ({
  getSql: () => (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');
    calls.push({ text, values });
    const key = ['markets_index', 'x_intents', 'ai_signals'].find((t) => text.includes(t)) ?? 'other';
    const r = results[key] ?? [];
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
  },
}));
vi.mock('@/lib/contracts', () => ({ arcChain: { id: 5042002 } }));
let v2Record: Record<string, unknown> | null = null;
vi.mock('@/lib/v2-repository', () => ({ getV2Market: async () => v2Record }));

import { loadMarketContext } from '@/lib/market-context';

const ID = `0x${'ab'.repeat(32)}`;
const NOW = 1_800_000_000;

beforeEach(() => {
  calls.length = 0;
  for (const k of Object.keys(results)) delete results[k];
  v2Record = null;
  vi.useFakeTimers();
  vi.setSystemTime(NOW * 1000);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('loadMarketContext', () => {
  it('returns null when the market is in neither table', async () => {
    expect(await loadMarketContext(ID)).toBeNull();
  });

  it('builds a V1 context from markets_index with rules and the AI median', async () => {
    results.markets_index = [{ question: 'BTC above 100k?', category: 'CRYPTO', resolution_time: NOW + 3600, analysis_json: { resolutionCriteria: 'CoinGecko close' } }];
    results.ai_signals = [{ m: 0.62 }];
    const ctx = await loadMarketContext('7');
    expect(ctx).toMatchObject({
      marketId: '7', generation: 'v1', question: 'BTC above 100k?', category: 'CRYPTO', closesAt: NOW + 3600,
      tradingCutoff: null, isOpen: true, rules: 'CoinGecko close', sourceName: null, sourceUrl: null,
      ifUnclear: null, marketYesPrice: null, aiMedian: 0.62,
    });
    expect(calls.find((c) => c.text.includes('ai_signals'))?.text).toMatch(/baseline-%/);
    expect(calls.find((c) => c.text.includes('ai_signals'))?.text).toMatch(/distinct on \(agent_id\)/);
  });

  it('marks a V1 market closed after its resolution time', async () => {
    results.markets_index = [{ question: 'q', category: 'CRYPTO', resolution_time: NOW - 1, analysis_json: null }];
    expect((await loadMarketContext('7'))?.isOpen).toBe(false);
  });

  it('builds a V2.1 X Intents context from the intent row', async () => {
    // On chain and in markets_v2, tradingCutoff is a duration: trading stops that many seconds before closeTime.
    v2Record = { marketId: ID, closeTime: NOW + 86400, tradingCutoff: 3600, closedEarlyAt: null, marketState: 'OPEN', categoryId: 5 };
    results.markets_index = [{ question: 'Placeholder', category: 'ECONOMICS', analysis_json: null }];
    results.x_intents = [{
      question: 'Will the FOMC cut rates on Dec 10?', rule: 'Fed statement shows a cut.', if_unclear: 'Resolves NO.',
      deadline: '2026-12-10', deadline_time: '2026-12-10T21:00:00.000Z', source_name: 'Federal Reserve',
      source_url: 'https://www.federalreserve.gov/', category: 'ECONOMICS',
    }];
    results.ai_signals = [{ m: null }];
    const ctx = await loadMarketContext(ID);
    expect(ctx).toMatchObject({
      generation: 'v2_1', question: 'Will the FOMC cut rates on Dec 10?', category: 'ECONOMICS',
      closesAt: NOW + 86400, tradingCutoff: NOW + 86400 - 3600, isOpen: true, rules: 'Fed statement shows a cut.',
      sourceName: 'Federal Reserve', sourceUrl: 'https://www.federalreserve.gov/', ifUnclear: 'Resolves NO.', aiMedian: null,
    });
    expect(calls.find((c) => c.text.includes('x_intents'))?.values).toContain(5042002);
  });

  it('is closed inside the trading cutoff window and after an early close', async () => {
    results.markets_index = [{ question: 'Q?', category: 'ECONOMICS', analysis_json: null }];
    results.x_intents = [];
    results.ai_signals = [{ m: null }];
    v2Record = { marketId: ID, closeTime: NOW + 1800, tradingCutoff: 3600, closedEarlyAt: null, marketState: 'OPEN', categoryId: 5 };
    expect((await loadMarketContext(ID))?.isOpen).toBe(false);
    v2Record = { marketId: ID, closeTime: NOW + 86400, tradingCutoff: 3600, closedEarlyAt: NOW - 60, marketState: 'OPEN', categoryId: 5 };
    expect((await loadMarketContext(ID))?.isOpen).toBe(false);
  });

  it('drops a source URL that is not http(s)', async () => {
    v2Record = { marketId: ID, closeTime: NOW + 10, tradingCutoff: null, marketState: 'OPEN', categoryId: 1 };
    results.x_intents = [{ question: 'q', rule: 'r', if_unclear: 'u', deadline: '2026-12-10', source_name: 'S', source_url: 'javascript:alert(1)', category: 'CRYPTO' }];
    const ctx = await loadMarketContext(ID);
    expect(ctx?.generation).toBe('v2');
    expect(ctx?.sourceUrl).toBeNull();
  });

  it('builds a V2 context from markets_index when there is no intent row, and is closed when not OPEN', async () => {
    v2Record = { marketId: ID, closeTime: NOW + 500, tradingCutoff: null, marketState: 'RESOLVED', categoryId: 1 };
    results.markets_index = [{ question: 'ETH up?', category: 'crypto', analysis_json: { resolutionCriteria: 'Price feed' } }];
    const ctx = await loadMarketContext(ID);
    expect(ctx).toMatchObject({ generation: 'v2', question: 'ETH up?', category: 'CRYPTO', rules: 'Price feed', isOpen: false });
  });

  it('reads the intent block of analysis_json when x_intents has no row', async () => {
    v2Record = { marketId: ID, closeTime: NOW + 500, tradingCutoff: null, marketState: 'OPEN', categoryId: 3 };
    results.markets_index = [{ question: 'EU sanctions?', category: 'POLITICS', analysis_json: { source: 'x-intent', xIntent: { rule: 'Official Journal lists it.', ifUnclear: 'NO', sourceName: 'EUR-Lex', sourceUrl: 'https://eur-lex.europa.eu/' } } }];
    const ctx = await loadMarketContext(ID);
    expect(ctx).toMatchObject({ rules: 'Official Journal lists it.', sourceName: 'EUR-Lex', sourceUrl: 'https://eur-lex.europa.eu/', ifUnclear: 'NO' });
  });

  it('survives a missing x_intents table (42P01)', async () => {
    v2Record = { marketId: ID, closeTime: NOW + 500, tradingCutoff: null, marketState: 'OPEN', categoryId: 1 };
    results.markets_index = [{ question: 'q', category: 'CRYPTO', analysis_json: null }];
    results.x_intents = Object.assign(new Error('no table'), { code: '42P01' });
    expect((await loadMarketContext(ID))?.question).toBe('q');
  });

  it('returns null for a V2 market with no question anywhere', async () => {
    v2Record = { marketId: ID, closeTime: NOW + 500, tradingCutoff: null, marketState: 'OPEN', categoryId: 1 };
    expect(await loadMarketContext(ID)).toBeNull();
  });
});
