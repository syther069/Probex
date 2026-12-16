import { describe, expect, it } from 'vitest';
import { buildIntentReport, type ReportInput, type ReportIntent } from '@/lib/x-intents-report';
import { MAX_CLAIMS, newResearch } from '@/lib/x-intents-research';

const MKT_A = '0x8aEd6937c3902E7C50D3C87331EF42D0B4E73844';
const MKT_B = '0x848Fb491e725653B7096C42B2e386B045bB624ff';

function intent(over: Partial<ReportIntent>): ReportIntent {
  return {
    id: 'i', status: 'draft', category: 'CRYPTO', question: 'Q?',
    createdAt: '2026-12-10T00:00:00.000Z', decidedAt: null, edited: false,
    publishedMarketId: null, error: null, ...over,
  };
}

function input(over: Partial<ReportInput> = {}): ReportInput {
  return {
    chainId: 5042002, testnet: true, windowDays: 30, generatedAt: '2026-12-14T00:00:00.000Z',
    intents: [], runs: [], markets: [], swaps: [], routerTrades: null, indexUpdatedAt: null, spend: null, ...over,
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
  const AMM_A = '0x4a3135d3017531b8652c9def7de876c69009c32b';
  const AMM_B = '0x4d45135e8aa3e6979688a4a1f780befdd2602fad';
  const YES_A = '0x00000000000000000000000000000000000000a1';
  const NO_A = '0x00000000000000000000000000000000000000a2';
  const published = [
    intent({ id: 'a', status: 'published', question: 'A?', publishedMarketId: '0xaa', decidedAt: '2026-12-10T01:00:00.000Z' }),
    intent({ id: 'b', status: 'published', question: 'B?', publishedMarketId: '0xbb', decidedAt: '2026-12-10T01:00:00.000Z' }),
  ];
  const markets = [
    { marketId: '0xAA', marketAddress: MKT_A, ammAddress: AMM_A.toUpperCase().replace('0X', '0x'), yesTokenAddress: YES_A, marketState: 'OPEN', oracleState: 'NONE', outcome: null },
    { marketId: '0xbb', marketAddress: MKT_B, ammAddress: AMM_B, yesTokenAddress: '0x00000000000000000000000000000000000000b1', marketState: 'RESOLVED', oracleState: 'SETTLED', outcome: 'NO' },
  ];
  // Stored as the indexer writes them: contract address lower case, addresses in payloads checksum case, amounts as strings.
  const swap = (amm: string, tokenIn: string) => ({ eventName: 'Swap', contractAddress: amm, payload: { trader: '0xRouter', tokenIn, amountIn: '1', amountOut: '1', protocolFee: '0' } });

  it('counts pool swaps per market and whether trading ran both ways, with volume unknown while the router is not indexed', () => {
    const r = buildIntentReport(input({
      intents: published, markets, routerTrades: null, indexUpdatedAt: '2026-12-07T14:19:08.632Z',
      swaps: [swap(AMM_A, YES_A.toUpperCase().replace('0X', '0x')), swap(AMM_A, NO_A), swap(AMM_A, NO_A), swap('0x0000000000000000000000000000000000000009', NO_A)],
    }));
    expect(r.trading.router).toBe('not_indexed');
    expect(r.trading.indexUpdatedAt).toBe('2026-12-07T14:19:08.632Z');
    expect(r.trading.markets.find((m) => m.intentId === 'a')).toMatchObject({ question: 'A?', trades: 3, bothDirections: true, volumeUsdc: null, traders: null, marketState: 'OPEN' });
    expect(r.trading.markets.find((m) => m.intentId === 'b')).toMatchObject({ trades: 0, bothDirections: false, volumeUsdc: null });
    expect(r.trading.summary).toEqual({ markets: 2, withTrades: 1, bothDirections: 1, zeroTrades: 1, medianTrades: 1.5, medianVolumeUsdc: null });
  });

  it('adds USDC volume and unique traders from router buys and sells once the router is indexed', () => {
    const r = buildIntentReport(input({
      intents: published, markets, swaps: [swap(AMM_A, NO_A)],
      routerTrades: [
        { eventName: 'Bought', contractAddress: '0xr', payload: { market: MKT_A.toLowerCase(), payer: '0x1', recipient: '0x1', yes: true, usdcIn: '5000000' } },
        { eventName: 'Bought', contractAddress: '0xr', payload: { market: MKT_A, payer: '0x1', recipient: '0x1', yes: true, usdcIn: '1000000' } },
        { eventName: 'Sold', contractAddress: '0xr', payload: { market: MKT_A, seller: '0x2', recipient: '0x2', yes: false, usdcOut: '2500000' } },
        { eventName: 'Bought', contractAddress: '0xr', payload: { market: '0x0000000000000000000000000000000000000001', payer: '0x9', yes: true, usdcIn: '9' } },
      ],
    }));
    expect(r.trading.router).toBe('indexed');
    expect(r.trading.markets.find((m) => m.intentId === 'a')).toMatchObject({ volumeUsdc: 8.5, traders: 2 });
    expect(r.trading.markets.find((m) => m.intentId === 'b')).toMatchObject({ volumeUsdc: 0, traders: 0 });
    expect(r.trading.summary.medianVolumeUsdc).toBe(4.25);
  });

  it('marks a published intent whose market is not in the market table', () => {
    const r = buildIntentReport(input({ intents: published, markets: [markets[0]], swaps: [] }));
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
        { marketId: '0xaa', marketAddress: MKT_A, ammAddress: '0x01', yesTokenAddress: '0x02', marketState: 'OPEN', oracleState: 'NONE', outcome: null },
        { marketId: '0xbb', marketAddress: MKT_B, ammAddress: '0x03', yesTokenAddress: '0x04', marketState: 'RESOLVED', oracleState: 'SETTLED', outcome: 'NO' },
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
  const spend = (over = {}) => ({ usd: 3, attempts: 10, unknownAttempts: 0, billedAttempts: 10, failedAttempts: 0, firstAt: '2026-12-01T00:00:00.000Z', ...over });

  it('averages the X Intents spend over drafts, approved and published markets', () => {
    const r = buildIntentReport(input({ intents: decided, spend: spend() }));
    expect(r.cost).toMatchObject({ status: 'recorded', totalUsd: 3, perDraftUsd: 0.5, perApprovedUsd: 1.5, perPublishedUsd: 3, since: '2026-12-01T00:00:00.000Z' });
  });

  it('divides only by drafts created since the ledger recorded its first X Intents call', () => {
    const older = intent({ id: 'old', createdAt: '2026-11-20T00:00:00.000Z', status: 'published', decidedAt: '2026-11-20T01:00:00.000Z', publishedMarketId: '0x9' });
    const r = buildIntentReport(input({ intents: [older, ...decided], spend: spend() }));
    expect(r.cost).toMatchObject({ perDraftUsd: 0.5, perApprovedUsd: 1.5, perPublishedUsd: 3 });
  });

  it('gives the provider failure rate and no average when there is nothing to divide by', () => {
    const r = buildIntentReport(input({ intents: [intent({})], spend: spend({ usd: 1, attempts: 4, unknownAttempts: 1, billedAttempts: 0, failedAttempts: 1 }) }));
    expect(r.cost.perPublishedUsd).toBeNull();
    expect(r.cost.unknownAttempts).toBe(1);
    expect(r.cost.failureRate).toBe(0.25);
  });

  it('says the ledger is missing instead of showing zero', () => {
    const r = buildIntentReport(input({ intents: decided, spend: null }));
    expect(r.cost).toMatchObject({ status: 'ledger_missing', totalUsd: null, perDraftUsd: null, failureRate: null });
  });

  it('says no usage was recorded when the ledger has no X Intents calls in the window', () => {
    const r = buildIntentReport(input({ intents: decided, spend: spend({ usd: 0, attempts: 0, billedAttempts: 0, firstAt: null }) }));
    expect(r.cost).toMatchObject({ status: 'no_usage', perDraftUsd: null, failureRate: null });
  });
});

describe('buildIntentReport: not measured', () => {
  it('lists the spec metrics that nothing records yet', () => {
    const r = buildIntentReport(input());
    expect(r.notMeasured.map((m) => m.metric)).toEqual(expect.arrayContaining([
      'Market detail views', 'Returning users', 'Coming Soon interest', 'First trade latency', 'Operator review time',
      'Topics discovered', 'Time from discovery to publication', 'Share of verified active topics', 'Rewrite rate',
      'Trades within 24 hours', 'Settlement completion time', 'Incorrect source or timing incidents', 'USDC volume and unique traders',
    ]));
  });
});

describe('buildIntentReport: cost funnel (independent audit, phase 9)', () => {
  it('divides the spend by scans, topics found, valid drafts, researched, approved, published and traded markets', () => {
    const done = { ...newResearch('r1', '2026-12-10T00:10:00.000Z'), state: 'completed' as const };
    const r = buildIntentReport(input({
      spend: { usd: 12, attempts: 20, unknownAttempts: 0, billedAttempts: 20, failedAttempts: 0, firstAt: '2026-12-01T00:00:00.000Z' },
      runs: [
        { id: 'r1', startedAt: '2026-12-10T00:00:00.000Z', finishedAt: '2026-12-10T00:04:00.000Z', drafted: 3, grokCalls: 9, errors: [], rejected: [{ reasons: ['x'] }, { reasons: ['y'] }, { reasons: ['z'] }] },
        { id: 'r2', startedAt: '2026-12-11T00:00:00.000Z', finishedAt: '2026-12-11T00:04:00.000Z', drafted: 1, grokCalls: 4, errors: [], rejected: [{ reasons: ['x'] }] },
      ],
      intents: [
        intent({ id: 'a', status: 'published', decidedAt: '2026-12-10T01:00:00.000Z', publishedMarketId: '0x' + 'a'.repeat(64), research: done }),
        intent({ id: 'b', status: 'approved', decidedAt: '2026-12-10T01:00:00.000Z', research: done }),
        intent({ id: 'c', status: 'rejected', decidedAt: '2026-12-10T01:00:00.000Z' }),
        intent({ id: 'd', status: 'draft' }),
      ],
      markets: [{ marketId: '0x' + 'a'.repeat(64), marketAddress: MKT_A, ammAddress: MKT_B, yesTokenAddress: MKT_A, marketState: 'OPEN', oracleState: 'NONE', outcome: null }],
      swaps: [{ eventName: 'Swap', contractAddress: MKT_B, payload: { amount0In: '1', amount1Out: '1' } }],
    }));
    expect(r.cost.funnel).toEqual({
      scans: 2, topics: 8, valid: 4, researched: 2, approved: 2, published: 1, traded: 1,
      perScanUsd: 6, perTopicUsd: 1.5, perValidUsd: 3, perResearchedUsd: 6, perApprovedUsd: 6, perPublishedUsd: 12, perTradedUsd: 12,
    });
  });

  it('shows no per-item figure where there is nothing to divide by, or no spend recorded', () => {
    const r = buildIntentReport(input({ spend: null, intents: [intent({})] }));
    expect(r.cost.funnel.perValidUsd).toBeNull();
    expect(r.cost.funnel.perTradedUsd).toBeNull();
  });
});

describe('buildIntentReport: pipeline monitoring (independent audit, phase 11)', () => {
  const NOW = '2026-12-14T00:00:00.000Z';
  const r1 = { id: 'r1', startedAt: '2026-12-13T21:00:00.000Z', finishedAt: '2026-12-13T21:04:00.000Z', drafted: 4, grokCalls: 6, errors: [], rejected: [] };
  const research = (over: object) => ({ ...newResearch('r1', '2026-12-13T21:10:00.000Z'), runId: 'pass-1', ...over });

  it('shows the last scan, the last enrich pass and the research state of every waiting draft', () => {
    const r = buildIntentReport(input({
      generatedAt: NOW, runs: [r1],
      intents: [
        intent({ id: 'a', scanRunId: 'r1', research: research({ state: 'completed', updatedAt: '2026-12-13T21:20:00.000Z' }) }),
        intent({ id: 'b', scanRunId: 'r1', research: research({ state: 'deferred_budget', deferredSteps: [{ step: 'debate', reason: 'budget' }] }) }),
        intent({ id: 'c', scanRunId: 'r1', research: research({ state: 'retryable_failure', failedSteps: [] }) }),
        intent({ id: 'd', scanRunId: 'r1', research: null }),
        intent({ id: 'e', scanRunId: 'r1', status: 'approved', research: null }),
      ],
    }));
    expect(r.pipeline).toEqual({
      lastScan: { id: 'r1', startedAt: r1.startedAt, finishedAt: r1.finishedAt, drafted: 4, grokCalls: 6 },
      lastEnrich: { at: '2026-12-13T21:20:00.000Z', passId: 'pass-1' },
      drafts: 4,
      research: { none: 1, completed: 1, deferred_budget: 1, retryable_failure: 1 },
      // Waiting drafts of a scan that finished over an hour ago, not yet researched (none, deferred or retry due).
      overdue: ['b', 'c', 'd'],
      // A waiting or failed state with no step saying why.
      reasonMissing: ['c'],
      abandoned: [],
    });
  });

  it('names abandoned drafts, and has no last enrich before any pass', () => {
    const r = buildIntentReport(input({
      generatedAt: NOW, runs: [r1],
      intents: [intent({ id: 'x', scanRunId: 'r1', research: { ...research({ state: 'processing', claimId: 'c', claimExpiresAt: '2026-12-13T21:30:00.000Z' }), claims: MAX_CLAIMS } })],
    }));
    expect(r.pipeline.abandoned).toEqual(['x']);
    const empty = buildIntentReport(input({ generatedAt: NOW }));
    expect(empty.pipeline.lastScan).toBeNull();
    expect(empty.pipeline.lastEnrich).toBeNull();
  });
});

describe('buildIntentReport: pipeline for drafts stored before the scan run id', () => {
  it('places a draft without scanRunId in the run whose start and finish contain its creation, as the enrich pass does', () => {
    const r = buildIntentReport(input({
      generatedAt: '2026-12-14T00:00:00.000Z',
      runs: [{ id: 'r0', startedAt: '2026-12-13T10:00:00.000Z', finishedAt: '2026-12-13T10:05:00.000Z', drafted: 1, grokCalls: 3, errors: [], rejected: [] }],
      intents: [
        intent({ id: 'old', createdAt: '2026-12-13T10:04:00.000Z', scanRunId: null, research: null }),
        intent({ id: 'stray', createdAt: '2026-12-13T12:00:00.000Z', scanRunId: null, research: null }),
      ],
    }));
    expect(r.pipeline.overdue).toEqual(['old']);
  });
});

describe('buildIntentReport: cost funnel counts the run that made the first recorded call', () => {
  it('a run that started just before the ledger first call but finished after it is a paid scan', () => {
    const r = buildIntentReport(input({
      spend: { usd: 4, attempts: 4, unknownAttempts: 0, billedAttempts: 4, failedAttempts: 0, firstAt: '2026-12-10T00:00:05.000Z' },
      runs: [{ id: 'r1', startedAt: '2026-12-10T00:00:00.000Z', finishedAt: '2026-12-10T00:03:00.000Z', drafted: 2, grokCalls: 4, errors: [], rejected: [{ reasons: ['x'] }] }],
      intents: [intent({ id: 'a', createdAt: '2026-12-10T00:02:00.000Z' }), intent({ id: 'b', createdAt: '2026-12-10T00:02:30.000Z' })],
    }));
    expect(r.cost.funnel.scans).toBe(1);
    expect(r.cost.funnel.topics).toBe(3);
    expect(r.cost.funnel.perScanUsd).toBe(4);
  });
});
