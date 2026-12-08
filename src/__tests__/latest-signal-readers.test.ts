import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { text: string; values: unknown[] }[] = [];
let rows: Record<string, unknown>[] = [];
vi.mock('@/lib/db', () => ({
  getSql: () => (strings: TemplateStringsArray, ...values: unknown[]) => { calls.push({ text: strings.join('?'), values }); return Promise.resolve(rows); },
}));
import { getSignals, getSignalCoverage } from '@/lib/signal-intelligence/repository';
import { getEventForecastSummaries } from '@/lib/signal-intelligence/event-forecast-store';
import { buildLeaderboard } from '@/lib/signal-intelligence/scoring';
import type { AIAgent, AISignal } from '@/lib/signal-intelligence/types';

beforeEach(() => { calls.length = 0; rows = []; });
const NEWER = /not exists \(select 1 from ai_signals n where n\.market_id = s\.market_id and n\.agent_id = s\.agent_id/;

describe('readers see only each agent\'s latest signal', () => {
  it('getSignals defaults to the latest signal per agent and market', async () => {
    await getSignals('m1');
    expect(calls[0].text).toMatch(NEWER);
    expect(calls[0].values).toContain('latest');
  });
  it('getSignals scoring view only counts signals made before the trading cutoff', async () => {
    await getSignals(undefined, 'scoring');
    expect(calls[0].text).toMatch(NEWER);
    expect(calls[0].text).toMatch(/markets_v2/);
    expect(calls[0].text).toMatch(/trading_cutoff/);
    expect(calls[0].text).toMatch(/generated_at < to_timestamp/);
    expect(calls[0].values).toContain('scoring');
  });
  it('getSignals history view keeps every revision (reconciliation resolves them all)', async () => {
    await getSignals('m1', 'history');
    expect(calls[0].values).toContain('history');
  });
  it('coverage counts, medians and ranges use the latest signal per agent only', async () => {
    await getSignalCoverage('m1');
    expect(calls[0].text).toMatch(/left join ai_signals s on s\.market_id = m\.market_id and s\.agent_id not like 'baseline-%'[\s\S]*and not exists \(select 1 from ai_signals n where n\.market_id = s\.market_id/);
  });
  it('page forecast summaries use the latest signal per agent only', async () => {
    rows = [];
    await getEventForecastSummaries(['m1']);
    expect(calls[0].text).toMatch(/not exists \(select 1 from ai_signals n/);
    expect(calls[0].text).toMatch(/baseline-%/);
  });
});

const agent = (id: string): AIAgent => ({ id, name: id, description: '', reasoningStyle: '', modelProvider: 'xAI', modelName: 'm', modelVersion: null, status: 'active', createdAt: '2026-01-01T00:00:00Z' });
const sig = (id: string, p: number): AISignal => ({ id, marketId: 'm1', agentId: 'a', agentName: 'a', modelProvider: 'xAI', modelName: 'm', modelVersion: null, generatedAt: '2026-12-01T00:00:00Z',
  snapshotAt: '2026-12-01T00:00:00Z', question: 'q', category: 'Economics', timeHorizon: '1 week', probability: p, confidenceRange: [0, 1], confidence: 0.5, supportingFactors: [], contradictingFactors: [],
  sources: [], previousSignalId: null, originalAnalysis: 'x', snapshot: {}, analysisHash: 'h', status: 'resolved', finalResult: 'YES', resolvedAt: '2026-12-10T00:00:00Z', resolutionSourceUrl: null, settlementTransactionHash: null });

describe('leaderboard', () => {
  it('counts an agent once per market when it is handed only the scoring view', () => {
    const [entry] = buildLeaderboard([agent('a')], [sig('latest', 0.9)]);
    expect(entry.total).toBe(1);
    expect(entry.resolved).toBe(1);
    expect(entry.brierScore).toBeCloseTo(0.01);
  });
});
