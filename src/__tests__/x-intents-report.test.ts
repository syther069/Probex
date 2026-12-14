import { describe, expect, it } from 'vitest';
import { buildIntentReport, type ReportInput, type ReportIntent } from '@/lib/x-intents-report';

const MKT_A = '0x8aEd6937c3902E7C50D3C87331EF42D0B4E73844';
const MKT_B = '0x848Fb491e725653B7096C42B2e386B045bB624ff';

function intent(over: Partial<ReportIntent>): ReportIntent {
  return {
    id: 'i', status: 'draft', category: 'CRYPTO', kind: 'event', grp: 'markets', question: 'Q?',
    createdAt: '2026-12-10T00:00:00.000Z', decidedAt: null, edited: false, qualityDecision: null,
    publishedMarketId: null, error: null, ...over,
  };
}

function input(over: Partial<ReportInput> = {}): ReportInput {
  return {
    chainId: 5042002, testnet: true, windowDays: 30, generatedAt: '2026-12-14T00:00:00.000Z',
    intents: [], runs: [], markets: [], trades: null, indexUpdatedAt: null, spend: null, ...over,
  };
}

describe('buildIntentReport: discovery', () => {
  it('counts approved, published and publish-failed drafts as approved, and rejects apart', () => {
    const r = buildIntentReport(input({
      intents: [
        intent({ id: 'a', status: 'approved', decidedAt: '2026-12-10T02:00:00.000Z' }),
        intent({ id: 'b', status: 'published', decidedAt: '2026-12-10T04:00:00.000Z', publishedMarketId: '0x1' }),
        intent({ id: 'c', status: 'failed', decidedAt: '2026-12-10T06:00:00.000Z', error: 'gate' }),
        intent({ id: 'd', status: 'rejected', decidedAt: '2026-12-10T08:00:00.000Z' }),
        intent({ id: 'e', status: 'draft' }),
        intent({ id: 'f', status: 'expired' }),
      ],
    }));
    expect(r.discovery.drafts).toBe(6);
    expect(r.discovery.decided).toBe(4);
    expect(r.discovery.approved).toBe(3);
    expect(r.discovery.rejected).toBe(1);
    expect(r.discovery.pending).toBe(1);
    expect(r.discovery.expired).toBe(1);
    expect(r.discovery.approvalRate).toBe(0.75);
    // 2, 4, 6, 8 hours: median 5
    expect(r.discovery.medianHoursToDecision).toBe(5);
  });

  it('has no approval rate or median when nothing was decided', () => {
    const r = buildIntentReport(input({ intents: [intent({})] }));
    expect(r.discovery.approvalRate).toBeNull();
    expect(r.discovery.medianHoursToDecision).toBeNull();
  });

  it('counts edited approvals and the code rejections by reason, most frequent first', () => {
    const r = buildIntentReport(input({
      intents: [intent({ status: 'approved', decidedAt: '2026-12-10T01:00:00.000Z', edited: true })],
      runs: [
        { startedAt: '2026-12-10T00:00:00.000Z', drafted: 3, grokCalls: 9, errors: ['x'],
          rejected: [{ reasons: ['too far out', 'no source'] }, { reasons: ['too far out'] }, 'not an object'] },
        { startedAt: '2026-12-11T00:00:00.000Z', drafted: 1, grokCalls: 4, errors: [], rejected: [{ reasons: [] }] },
      ],
    }));
    expect(r.discovery.edited).toBe(1);
    expect(r.discovery.runs).toBe(2);
    expect(r.discovery.grokCalls).toBe(13);
    expect(r.discovery.runErrors).toBe(1);
    expect(r.discovery.codeRejected).toBe(4);
    expect(r.discovery.rejectionReasons).toEqual([
      { reason: 'too far out', count: 2 }, { reason: 'no source', count: 1 }, { reason: 'no reason recorded', count: 2 },
    ]);
  });

  it('breaks drafts down by category', () => {
    const r = buildIntentReport(input({
      intents: [
        intent({ category: 'CRYPTO', status: 'published', decidedAt: '2026-12-10T01:00:00.000Z' }),
        intent({ category: 'CRYPTO', status: 'rejected', decidedAt: '2026-12-10T01:00:00.000Z' }),
        intent({ category: 'POLITICS' }),
      ],
    }));
    expect(r.byCategory).toEqual([
      { category: 'CRYPTO', drafts: 2, approved: 1, rejected: 1, published: 1 },
      { category: 'POLITICS', drafts: 1, approved: 0, rejected: 0, published: 0 },
    ]);
  });
});

describe('buildIntentReport: trading', () => {
  const published = [
    intent({ id: 'a', status: 'published', question: 'A?', publishedMarketId: '0xaa', decidedAt: '2026-12-10T01:00:00.000Z' }),
    intent({ id: 'b', status: 'published', question: 'B?', publishedMarketId: '0xbb', decidedAt: '2026-12-10T01:00:00.000Z' }),
  ];
  const markets = [
    { marketId: '0xAA', marketAddress: MKT_A, marketState: 'OPEN', oracleState: 'NONE', outcome: null },
    { marketId: '0xbb', marketAddress: MKT_B, marketState: 'RESOLVED', oracleState: 'SETTLED', outcome: 'NO' },
  ];

  it('says trading is not measured when the index holds no trade events for the network', () => {
    const r = buildIntentReport(input({ intents: published, markets, trades: null, indexUpdatedAt: '2026-12-07T14:19:08.632Z' }));
    expect(r.trading.status).toBe('not_indexed');
    expect(r.trading.markets).toEqual([]);
    expect(r.trading.indexUpdatedAt).toBe('2026-12-07T14:19:08.632Z');
  });

  it('counts router buys and sells per market, in USDC, with unique traders and sides', () => {
    const r = buildIntentReport(input({
      intents: published, markets,
      trades: [
        { eventName: 'Bought', payload: { market: MKT_A.toLowerCase(), payer: '0x1', recipient: '0x1', yes: true, usdcIn: '5000000' } },
        { eventName: 'Bought', payload: { market: MKT_A, payer: '0x1', recipient: '0x1', yes: true, usdcIn: '1000000' } },
        { eventName: 'Sold', payload: { market: MKT_A, seller: '0x2', recipient: '0x2', yes: false, usdcOut: '2500000' } },
        { eventName: 'Bought', payload: { market: '0x0000000000000000000000000000000000000001', payer: '0x9', yes: true, usdcIn: '9' } },
      ],
    }));
    expect(r.trading.status).toBe('indexed');
    const a = r.trading.markets.find((m) => m.intentId === 'a')!;
    expect(a).toMatchObject({ question: 'A?', trades: 3, volumeUsdc: 8.5, traders: 2, bothSides: true, marketState: 'OPEN' });
    const b = r.trading.markets.find((m) => m.intentId === 'b')!;
    expect(b).toMatchObject({ trades: 0, volumeUsdc: 0, traders: 0, bothSides: false });
    expect(r.trading.summary).toEqual({ markets: 2, withTrades: 1, bothSides: 1, zeroTrades: 1, medianVolumeUsdc: 4.25 });
  });

  it('marks a published intent whose market is not in the market table', () => {
    const r = buildIntentReport(input({ intents: published, markets: [markets[0]], trades: [] }));
    expect(r.trading.markets.find((m) => m.intentId === 'b')).toMatchObject({ marketState: null, trades: null });
    expect(r.trading.summary.markets).toBe(1);
  });
});

describe('buildIntentReport: settlement', () => {
  it('counts published markets by state and outcome and lists publish failures', () => {
    const r = buildIntentReport(input({
      intents: [
        intent({ id: 'a', status: 'published', publishedMarketId: '0xaa', decidedAt: '2026-12-10T01:00:00.000Z' }),
        intent({ id: 'b', status: 'published', publishedMarketId: '0xbb', decidedAt: '2026-12-10T01:00:00.000Z' }),
        intent({ id: 'c', status: 'failed', question: 'C?', error: 'duplicate', decidedAt: '2026-12-10T01:00:00.000Z' }),
      ],
      markets: [
        { marketId: '0xaa', marketAddress: MKT_A, marketState: 'OPEN', oracleState: 'NONE', outcome: null },
        { marketId: '0xbb', marketAddress: MKT_B, marketState: 'RESOLVED', oracleState: 'SETTLED', outcome: 'NO' },
      ],
    }));
    expect(r.settlement.byState).toEqual({ OPEN: 1, CLOSED: 0, RESOLVED: 1, VOIDED: 0, unknown: 0 });
    expect(r.settlement.outcomes).toEqual({ YES: 0, NO: 1, UNDETERMINED: 0 });
    expect(r.settlement.publishFailures).toEqual([{ intentId: 'c', question: 'C?', error: 'duplicate' }]);
  });
});

describe('buildIntentReport: research cost', () => {
  const decided = [
    ...Array.from({ length: 4 }, (_, i) => intent({ id: `d${i}` })),
    intent({ id: 'a', status: 'approved', decidedAt: '2026-12-10T01:00:00.000Z' }),
    intent({ id: 'p', status: 'published', decidedAt: '2026-12-10T01:00:00.000Z', publishedMarketId: '0x1' }),
  ];

  it('averages the X Intents spend over drafts, approved and published markets', () => {
    const r = buildIntentReport(input({ intents: decided, spend: { usd: 3, attempts: 10, unknownAttempts: 0, billedAttempts: 10 } }));
    expect(r.cost).toMatchObject({ status: 'recorded', totalUsd: 3, perDraftUsd: 0.5, perApprovedUsd: 1.5, perPublishedUsd: 3 });
  });

  it('gives no average when there is nothing to divide by', () => {
    const r = buildIntentReport(input({ intents: [intent({})], spend: { usd: 1, attempts: 2, unknownAttempts: 1, billedAttempts: 0 } }));
    expect(r.cost.perPublishedUsd).toBeNull();
    expect(r.cost.unknownAttempts).toBe(1);
  });

  it('says the ledger is missing instead of showing zero', () => {
    const r = buildIntentReport(input({ intents: decided, spend: null }));
    expect(r.cost).toMatchObject({ status: 'ledger_missing', totalUsd: null, perDraftUsd: null });
  });

  it('says no usage was recorded when the ledger has no X Intents calls in the window', () => {
    const r = buildIntentReport(input({ intents: decided, spend: { usd: 0, attempts: 0, unknownAttempts: 0, billedAttempts: 0 } }));
    expect(r.cost).toMatchObject({ status: 'no_usage', perDraftUsd: null });
  });
});

describe('buildIntentReport: not measured', () => {
  it('lists the spec metrics that nothing records yet', () => {
    const r = buildIntentReport(input());
    expect(r.notMeasured.map((m) => m.metric)).toEqual(expect.arrayContaining([
      'Market detail views', 'Returning users', 'Coming Soon interest', 'First trade latency', 'Operator review time',
    ]));
  });
});
