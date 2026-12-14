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

const intentRow = (over: Record<string, unknown> = {}) => ({
  id: 'a', status: 'published', category: 'ECONOMICS', kind: 'event', grp: 'world', question: 'Q?',
  created_at: new Date('2026-12-10T00:00:00Z'), decided_at: new Date('2026-12-10T03:00:00Z'), edited: null,
  quality_decision: null, published_market_id: '0xAB', error: null, ...over,
});

beforeEach(() => { calls.length = 0; results = []; ledgerReady = true; });

describe('loadReportInput', () => {
  it('reads intents, runs, markets, trades, index time and spend for one network and window', async () => {
    results = [
      [intentRow()],
      [{ started_at: new Date('2026-12-10T00:00:00Z'), drafted: 3, grok_calls: 9, rejected: [{ reasons: ['x'] }], errors: [] }],
      [{ at: new Date('2026-12-07T14:19:08Z') }],
      [{ market_id: '0xab', market_address: MKT, market_state: 'OPEN', oracle_state: 'NONE', outcome: null }],
      [{ any: true }],
      [{ event_name: 'Bought', payload: { market: MKT, usdcIn: '1' } }],
      [{ usd: '0.25', attempts: '2', unknown: '0', billed: '2' }],
    ];
    const input = await loadReportInput(CHAIN, true, 30, NOW);
    expect(input.intents[0]).toMatchObject({ id: 'a', createdAt: '2026-12-10T00:00:00.000Z', decidedAt: '2026-12-10T03:00:00.000Z', edited: false, publishedMarketId: '0xAB' });
    expect(input.runs[0]).toEqual({ startedAt: '2026-12-10T00:00:00.000Z', drafted: 3, grokCalls: 9, rejected: [{ reasons: ['x'] }], errors: [] });
    expect(input.indexUpdatedAt).toBe('2026-12-07T14:19:08.000Z');
    expect(input.markets[0]).toEqual({ marketId: '0xab', marketAddress: MKT, marketState: 'OPEN', oracleState: 'NONE', outcome: null });
    expect(input.trades).toEqual([{ eventName: 'Bought', payload: { market: MKT, usdcIn: '1' } }]);
    expect(input.spend).toEqual({ usd: 0.25, attempts: 2, unknownAttempts: 0, billedAttempts: 2 });
    // Every read is scoped to the network; the window starts 30 days back.
    const since = new Date('2026-11-14T00:00:00.000Z').toISOString();
    expect(calls[0].values).toEqual([CHAIN, since]);
    expect(calls[3].values).toEqual([CHAIN, ['0xab']]);
    expect(calls[5].values).toEqual([CHAIN, [MKT.toLowerCase()]]);
    expect(calls[6].text).toContain("feature like 'x-intents.%'");
    expect(calls[6].values).toEqual([CHAIN, since]);
  });

  it('reports trades as null when the index holds no trade events for the network', async () => {
    results = [[intentRow()], [], [{ at: null }], [{ market_id: '0xab', market_address: MKT, market_state: 'OPEN', oracle_state: 'NONE', outcome: null }], [{ any: false }], [{ usd: 0, attempts: 0, unknown: 0, billed: 0 }]];
    const input = await loadReportInput(CHAIN, true, 30, NOW);
    expect(input.trades).toBeNull();
    expect(input.indexUpdatedAt).toBeNull();
    expect(calls.some((c) => c.text.includes('payload->>'))).toBe(false);
  });

  it('skips market and trade reads when nothing was published, and spend when the ledger is missing', async () => {
    ledgerReady = false;
    results = [[intentRow({ status: 'draft', published_market_id: null, decided_at: null, edited: true })], [], [{ at: null }], [{ any: true }]];
    const input = await loadReportInput(CHAIN, false, 7, NOW);
    expect(input.markets).toEqual([]);
    expect(input.trades).toEqual([]);
    expect(input.spend).toBeNull();
    expect(input.intents[0].edited).toBe(true);
    expect(calls).toHaveLength(4);
  });
});
