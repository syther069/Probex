import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/db', () => ({ getSql: () => mocks.query }));
vi.mock('@/lib/markets/externalSettlement', () => ({ getExternalSettlementsByArcMarketIds: async () => new Map() }));
import { toSerializableV2Markets, withEventForecast } from '@/lib/v2-market-adapter';
import { marketScope } from '@/lib/market-scope';
import { toUiMarket } from '@/lib/ui-market';
import { winningToken } from '@/lib/market-display';
import { generateScheduledSignals, enqueueEventForecastJobs } from '@/lib/signal-intelligence/operations';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const record = (over: Record<string, unknown> = {}) => ({ marketId: '0xabc', marketAddress: '0x1', ammAddress: '0x2', yesTokenAddress: '0x3', noTokenAddress: '0x4', collateralAddress: '0x5',
  oracleAdapterAddress: '0x6', categoryId: 5, categoryVersion: 1, oraclePolicyId: 1, oraclePolicyVersion: 1, feeVersion: 1, metadataSchemaVersion: 1, termsHash: '0x', resolutionSourceHash: '0x',
  ancillaryDataHash: '0x', metadataURI: '', liveness: 1, voidAfter: 1, tradingCutoff: 100, closedEarlyAt: null, oracleState: 'NONE', oracleRequestKey: null, resolutionRequestedAt: null,
  updatedBlock: '1', closeTime: 2_000_000_000, collateralLiability: '0', marketState: 'OPEN', outcome: null, ...over });
const sig = (p: number) => ({ market_id: '0xabc', probability: String(p), confidence: '0.6', model_provider: 'xAI' });

beforeEach(() => { vi.clearAllMocks(); vi.stubEnv('ENABLE_EVENT_FORECASTS', 'true'); });
afterEach(() => vi.unstubAllEnvs());

describe('V2 market adapter overlays the stored AI forecast', () => {
  const setup = (signals: unknown[]) => mocks.query
    .mockResolvedValueOnce([{ market_id: '0xabc', question: 'Will CPI beat?', analysis_json: { xIntent: {} }, category: 'ECONOMICS' }]) // display rows
    .mockResolvedValueOnce(signals);

  it('gives hasForecast, pick, forecast, confidence and agreement from the median of stored signals', async () => {
    setup([sig(0.3), sig(0.6), sig(0.4)]);
    const [market] = await toSerializableV2Markets([record() as never], marketScope('testnet'));
    const ui = toUiMarket(market);
    expect(ui).toMatchObject({ hasForecast: true, agentPick: 'NO', probability: 40, confidence: 60, agreement: { agree: 2, total: 3, family: 'Grok' } });
    expect(ui.description).toBe('Will CPI beat?');
  });

  it('has no forecast with fewer than two agents or with the flag off', async () => {
    setup([sig(0.3)]);
    expect(toUiMarket((await toSerializableV2Markets([record() as never], marketScope('testnet')))[0]).hasForecast).toBe(false);
    vi.stubEnv('ENABLE_EVENT_FORECASTS', 'false');
    mocks.query.mockReset().mockResolvedValueOnce([{ market_id: '0xabc', question: 'q', analysis_json: {}, category: 'ECONOMICS' }]);
    expect(toUiMarket((await toSerializableV2Markets([record() as never], marketScope('testnet')))[0]).hasForecast).toBe(false);
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it('a NO pick keeps trade tokens straight: a YES result reads FADE, so YES won', async () => {
    setup([sig(0.3), sig(0.2)]);
    const [market] = await toSerializableV2Markets([record({ marketState: 'RESOLVED', outcome: 'YES' }) as never], marketScope('testnet'));
    expect(market.outcome).toBe('FADE');
    expect(winningToken(market.outcome, 'NO')).toBe('YES');
  });

  it('leaves mirrored venue markets alone', () => {
    const mirrored = { source: 'polymarket', thesisSide: 'YES' } as never;
    expect(withEventForecast(mirrored, { probability: 10, confidence: 50, prediction: 'NO', agreement: { agree: 2, total: 2, family: null } })).toBe(mirrored);
  });
});

describe('jobs', () => {
  it('backfill inserts open V2/V2.1 markets that have a display row, on conflict do nothing', async () => {
    mocks.query.mockResolvedValue([]);
    await enqueueEventForecastJobs();
    const text = (mocks.query.mock.calls[0][0] as TemplateStringsArray).join('?');
    expect(text).toMatch(/insert into signal_generation_jobs/);
    expect(text).toMatch(/from markets_v2 v join markets_index m/);
    expect(text).toMatch(/on conflict \(market_id\) do nothing/);
  });
  it('the scheduled run backfills first only under the flag, and claims markets_v2 jobs and skips closed V2 markets', async () => {
    mocks.query.mockResolvedValue([]);
    await generateScheduledSignals({ maxMarkets: 1 });
    expect((mocks.query.mock.calls[0][0] as TemplateStringsArray).join('?')).toMatch(/insert into signal_generation_jobs/);
    const claim = (mocks.query.mock.calls[1][0] as TemplateStringsArray).join('?');
    expect(claim).toMatch(/left join markets_v2 mv/);
    vi.stubEnv('ENABLE_EVENT_FORECASTS', 'false');
    mocks.query.mockClear();
    await generateScheduledSignals({ maxMarkets: 1 });
    expect((mocks.query.mock.calls[0][0] as TemplateStringsArray).join('?')).toMatch(/update signal_generation_jobs j set status = 'running'/);
  });
  it('both indexers enqueue an open market behind the flag, guarded by the display row', () => {
    // index-v2_1 and index-v3 share market-indexer.ts.
    for (const file of ['app/api/cron/index-v2/route.ts', 'lib/market-indexer.ts']) {
      const src = readFileSync(join(process.cwd(), 'src', file), 'utf8');
      expect(src).toContain('eventForecastsEnabled() && market.marketState');
      expect(src).toContain('insert into signal_generation_jobs');
      expect(src).toContain('on conflict (market_id) do nothing');
      expect(src).toContain('select 1 from markets_index m');
    }
  });
});
