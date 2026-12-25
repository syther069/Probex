import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ unstable_cache: (load: unknown) => load }));
const totals = vi.fn();
vi.mock('@/lib/indexed-markets', () => ({ getIndexedTotals: (chainId: number) => totals(chainId) }));
let forecastsOn = true;
vi.mock('@/lib/signal-intelligence/flags', () => ({ eventForecastsEnabled: () => forecastsOn }));

import { daysOfBlocks, loadAnalyticsInput } from '@/lib/analytics-store';
import { buildAnalytics } from '@/lib/analytics';
import type { MarketScope } from '@/lib/market-scope';

const CHAIN = 5042002;
const calls: { text: string; values: unknown[] }[] = [];
/** Rows by a word that names the query; an Error makes that read fail. */
let tables: Record<string, Record<string, unknown>[] | Error> = {};
const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
  const text = strings.join('?').replace(/\s+/g, ' ').trim();
  calls.push({ text, values });
  // The table the query reads first; a later one can be inside a subquery.
  const key = Object.keys(tables).filter((k) => text.includes(`from ${k}`)).sort((a, b) => text.indexOf(`from ${a}`) - text.indexOf(`from ${b}`))[0];
  const rows = key ? tables[key] : [];
  return rows instanceof Error ? Promise.reject(rows) : Promise.resolve(rows);
};
const scope = (over: Partial<MarketScope> = {}): MarketScope => ({ network: 'testnet', chainId: CHAIN, version: 'v2_1', enabled: true, live: true, sql: () => sql as never, ...over });
const day = vi.fn(async (block: number) => `2026-12-${String(block).padStart(2, '0')}`);

const MARKET = '0x848Fb491e725653B7096C42B2e386B045bB624ff';
const marketRow = {
  market_id: '0xab', market_address: MARKET, amm_address: '0xAMM', yes_token_address: '0xYES', oracle_request_key: '0xkey', market_state: 'RESOLVED', outcome: 'YES',
  close_time: '1796947199', trading_cutoff: '3600', closed_early_at: null, liveness: '86400', question: 'Q?', category: 'ECONOMICS', analysis_json: { source: 'x-intent' },
};

beforeEach(() => {
  calls.length = 0;
  forecastsOn = true;
  day.mockClear();
  totals.mockReset().mockResolvedValue({ totalMarkets: 9 });
  tables = {
    'markets_v2 m': [marketRow],
    indexed_events_v2: [{ event_name: 'Bought', contract_address: '0xROUTER', block_number: '19', transaction_hash: '0xt', payload: { market: MARKET, payer: '0xA', usdcIn: '10000000' } }],
    market_reconciliation_v2: [{ market_address: MARKET.toLowerCase(), collateral_balance: '149751242', collateral_liability: '149751242', is_solvent: true, checked_block: '79192765' }],
    ai_signals: [{ market_id: '0xab', agent_id: 'macro', probability: '0.58', confidence: '0.6', model_provider: 'xai', generated_at: new Date('2026-12-07T18:51:55Z') }],
    oracle_attempts: [{ market_id: '0xab', provider: 'coingecko', observed_value: '45120.5', observed_at: new Date('2026-12-24T00:00:30Z') }],
    sync_state: [{ last_block: '79192765', updated_at: new Date('2026-12-25T13:33:05Z') }],
  };
});

describe('loadAnalyticsInput', () => {
  it('reads one network: V2.1 markets, canonical events, the newest check per market whatever the spelling of its address', async () => {
    const input = await loadAnalyticsInput(scope(), day);
    expect(input).toEqual({
      indexed: { block: 79_192_765, at: '2026-12-25T13:33:05.000Z' },
      markets: [{
        marketId: '0xab', marketAddress: MARKET, ammAddress: '0xAMM', yesTokenAddress: '0xYES', requestKey: '0xkey', state: 'RESOLVED', outcome: 'YES',
        closeTime: 1_796_947_199, tradingCutoff: 3600, closedEarlyAt: null, disputeSeconds: 86_400, question: 'Q?', category: 'ECONOMICS', analysis: { source: 'x-intent' },
      }],
      events: [{ name: 'Bought', contract: '0xrouter', block: 19, tx: '0xt', payload: { market: MARKET, payer: '0xA', usdcIn: '10000000' } }],
      checks: [{ marketAddress: MARKET.toLowerCase(), held: '149751242', owed: '149751242', solvent: true, block: 79_192_765 }],
      forecasts: [{ marketId: '0xab', agentId: 'macro', probability: 0.58, confidence: 0.6, modelProvider: 'xai', at: '2026-12-07T18:51:55.000Z' }],
      observed: [{ marketId: '0xab', provider: 'coingecko', value: '45120.5', at: '2026-12-24T00:00:30.000Z' }],
      tradeDays: { 19: '2026-12-19' },
      olderPools: { totalMarkets: 9 },
    });
    const query = (word: string) => calls.find((c) => c.text.includes(word))!;
    for (const c of calls.filter((x) => !x.text.includes('from sync_state'))) expect(c.values, c.text).toContain(CHAIN);
    for (const word of ['from markets_v2 m', 'from market_reconciliation_v2', 'from ai_signals', 'from oracle_attempts']) expect(query(word).text).toMatch(/trading_cutoff is not null/);
    expect(query('from indexed_events_v2').text).toMatch(/canonical/);
    expect(query('from market_reconciliation_v2').text).toMatch(/distinct on \(lower\(r\.market_address\)\)/);
    expect(query('from ai_signals').text).toMatch(/not like 'baseline-%'/);
    expect(query('from sync_state').values).toEqual(['arc-v2.1:5042002']);
    expect(calls.every((c) => /^select/i.test(c.text))).toBe(true);
    expect(() => buildAnalytics(input, 1_798_207_200)).not.toThrow();
  });

  it('fails as a whole when markets, events or the position of the index cannot be read', async () => {
    for (const key of ['markets_v2 m', 'indexed_events_v2', 'sync_state']) {
      const kept = tables[key];
      tables[key] = new Error('down');
      await expect(loadAnalyticsInput(scope(), day), key).rejects.toThrow('down');
      tables[key] = kept;
    }
  });

  it('marks a side read that failed as unknown and keeps the rest', async () => {
    tables.market_reconciliation_v2 = new Error('down');
    tables.ai_signals = new Error('down');
    tables.oracle_attempts = new Error('down');
    totals.mockRejectedValue(new Error('down'));
    day.mockRejectedValueOnce(new Error('Arc is down'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const input = await loadAnalyticsInput(scope(), day);
    expect(input).toMatchObject({ checks: null, forecasts: null, observed: [], tradeDays: null, olderPools: null });
    expect(input.markets).toHaveLength(1);
  });

  it('has no index position before the first update', async () => {
    tables.sync_state = [];
    expect((await loadAnalyticsInput(scope(), day)).indexed).toBeNull();
  });

  it('reads no forecasts while they are switched off, and no old pools for V3', async () => {
    forecastsOn = false;
    const input = await loadAnalyticsInput(scope({ version: 'v3' }), day);
    expect(input).toMatchObject({ forecasts: null, olderPools: null });
    expect(calls.some((c) => c.text.includes('ai_signals'))).toBe(false);
    expect(totals).not.toHaveBeenCalled();
    expect(calls.find((c) => c.text.includes('from sync_state'))?.values).toEqual(['arc-v3:5042002']);
  });
});

describe('daysOfBlocks', () => {
  it('gives every block its day with few reads, because blocks are in time order', async () => {
    const blocks = Array.from({ length: 400 }, (_, i) => i);
    const read = vi.fn(async (block: number) => (block < 250 ? '2026-12-20' : '2026-12-21'));
    const days = await daysOfBlocks(blocks, read);
    expect(Object.keys(days)).toHaveLength(400);
    expect([days[0], days[249], days[250], days[399]]).toEqual(['2026-12-20', '2026-12-20', '2026-12-21', '2026-12-21']);
    expect(read.mock.calls.length).toBeLessThan(25);
  });

  it('handles none, one and unsorted blocks', async () => {
    expect(await daysOfBlocks([], day)).toEqual({});
    expect(await daysOfBlocks([7], day)).toEqual({ 7: '2026-12-07' });
    expect(await daysOfBlocks([9, 7, 8, 7], day)).toEqual({ 7: '2026-12-07', 8: '2026-12-08', 9: '2026-12-09' });
  });
});
