import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { text: string; values: unknown[] }[] = [];
let results: Record<string, unknown>[][] = [];
vi.mock('@/lib/db', () => ({
  getSql: () => (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join('?').replace(/\s+/g, ' ').trim(), values });
    return Promise.resolve(results.shift() ?? []);
  },
}));
let ledgerReady = true;
vi.mock('@/lib/ai-usage-store', () => ({ usageLedgerReady: async () => ledgerReady }));

import { loadReportInput } from '@/lib/x-intents-report-store';

const CHAIN = 5042002;
const NOW = new Date('2026-12-14T00:00:00.000Z');
const MKT = '0x8aEd6937c3902E7C50D3C87331EF42D0B4E73844';
const AMM = '0x4a3135d3017531B8652c9DEf7de876C69009C32B';

const intentRow = (over: Record<string, unknown> = {}) => ({
  id: 'a', status: 'published', category: 'ECONOMICS', question: 'Q?',
  created_at: new Date('2026-12-10T00:00:00Z'), decided_at: new Date('2026-12-10T03:00:00Z'), edited: null,
  published_market_id: '0xAB', error: null, scan_run_id: 'run-1', research: { state: 'completed' }, ...over,
});

beforeEach(() => { calls.length = 0; results = []; ledgerReady = true; });

describe('loadReportInput', () => {
  const marketRow = { market_id: '0xab', market_address: MKT, amm_address: AMM, yes_token_address: '0xYes', market_state: 'OPEN', oracle_state: 'NONE', outcome: null };

  it('reads intents, runs, markets, pool swaps, router trades, index time and spend for one network and window', async () => {
    results = [
      [intentRow()],
      [{ id: 'run-1', started_at: new Date('2026-12-10T00:00:00Z'), finished_at: null, drafted: 3, grok_calls: 9, rejected: [{ reasons: ['x'] }], errors: [] }],
      [{ at: new Date('2026-12-07T14:19:08Z') }],
      [marketRow],
      [{ event_name: 'Swap', contract_address: AMM.toLowerCase(), payload: { tokenIn: '0xYes' } }],
      [{ any: true }],
      [{ event_name: 'Bought', contract_address: '0xr', payload: { market: MKT, usdcIn: '1' } }],
      [{ usd: '0.25', attempts: '2', unknown: '0', billed: '2', failed: '1', first_at: new Date('2026-12-13T00:00:00Z') }],
    ];
    const input = await loadReportInput(CHAIN, true, 30, NOW);
    expect(input.intents[0]).toEqual({ id: 'a', status: 'published', category: 'ECONOMICS', question: 'Q?', createdAt: '2026-12-10T00:00:00.000Z',
      decidedAt: '2026-12-10T03:00:00.000Z', edited: false, publishedMarketId: '0xAB', error: null,
      // Independent audit, phase 11: the scan run and the research state, for the pipeline section.
      scanRunId: 'run-1', research: { state: 'completed' } });
    expect(input.runs[0]).toEqual({ id: 'run-1', startedAt: '2026-12-10T00:00:00.000Z', finishedAt: null, drafted: 3, grokCalls: 9, rejected: [{ reasons: ['x'] }], errors: [] });
    expect(calls[0].text).toMatch(/evidence->>'scanRunId' as scan_run_id, evidence->'research' as research/);
    expect(input.indexUpdatedAt).toBe('2026-12-07T14:19:08.000Z');
    expect(input.markets[0]).toEqual({ marketId: '0xab', marketAddress: MKT, ammAddress: AMM, yesTokenAddress: '0xYes', marketState: 'OPEN', oracleState: 'NONE', outcome: null });
    expect(input.swaps).toEqual([{ eventName: 'Swap', contractAddress: AMM.toLowerCase(), payload: { tokenIn: '0xYes' } }]);
    expect(input.routerTrades).toEqual([{ eventName: 'Bought', contractAddress: '0xr', payload: { market: MKT, usdcIn: '1' } }]);
    expect(input.spend).toEqual({ usd: 0.25, attempts: 2, unknownAttempts: 0, billedAttempts: 2, failedAttempts: 1, firstAt: '2026-12-13T00:00:00.000Z' });
    // Every read is scoped to the network; the window starts 30 days back.
    const since = new Date('2026-11-14T00:00:00.000Z').toISOString();
    expect(calls[0].values).toEqual([CHAIN, since]);
    expect(calls[3].values).toEqual([CHAIN, ['0xab']]);
    expect(calls[4].values).toEqual([CHAIN, [AMM.toLowerCase()]]);
    expect(calls[6].values).toEqual([CHAIN, [MKT.toLowerCase()]]);
    expect(calls[7].text).toContain("feature like 'x-intents.%'");
    expect(calls[7].values.at(-1)).toBe(CHAIN);
    expect(calls[7].values.slice(0, -1).every((v) => v === since)).toBe(true);
  });

  it('reports router trades as null when the index holds none for the network', async () => {
    results = [[intentRow()], [], [{ at: null }], [marketRow], [], [{ any: false }], [{ usd: 0, attempts: 0, unknown: 0, billed: 0, failed: 0, first_at: null }]];
    const input = await loadReportInput(CHAIN, true, 30, NOW);
    expect(input.routerTrades).toBeNull();
    expect(input.swaps).toEqual([]);
    expect(input.indexUpdatedAt).toBeNull();
    expect(input.spend?.firstAt).toBeNull();
    expect(calls.some((c) => c.text.includes("payload->>'market'"))).toBe(false);
  });

  it('skips market and trade reads when nothing was published, and spend when the ledger is missing', async () => {
    ledgerReady = false;
    results = [[intentRow({ status: 'draft', published_market_id: null, decided_at: null, edited: true })], [], [{ at: null }], [{ any: true }]];
    const input = await loadReportInput(CHAIN, false, 7, NOW);
    expect(input.markets).toEqual([]);
    expect(input.swaps).toEqual([]);
    expect(input.routerTrades).toEqual([]);
    expect(input.spend).toBeNull();
    expect(input.intents[0].edited).toBe(true);
    expect(calls).toHaveLength(4);
  });
});
