import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/db', () => ({ getSql: () => mocks.query }));
vi.mock('@/lib/signal-intelligence/generation', () => ({ generateMarketSignals: vi.fn() }));

import { isMirroredVenueAnalysis, type AnalysisLike } from '@/lib/market-display';
import { isMirroredAnalysis } from '@/lib/v2-settlement-keeper';
import { enqueueEventForecastJobs } from '@/lib/signal-intelligence/operations';

beforeEach(() => mocks.query.mockReset());

// One table, two readers: the page (market-display) and the settlement keeper must agree on every row.
const cases: { name: string; analysis: Record<string, unknown>; mirrored: boolean }[] = [
  { name: 'venue source', analysis: { source: 'polymarket', venuePrice: 0.4 }, mirrored: true },
  { name: 'venue source without thesisSide', analysis: { source: 'kalshi' }, mirrored: true },
  { name: 'thesisSide without source', analysis: { thesisSide: 'YES' }, mirrored: true },
  { name: 'venue source and thesisSide', analysis: { source: 'manifold', thesisSide: 'NO' }, mirrored: true },
  { name: 'x-intent', analysis: { source: 'x-intent', xIntent: { id: 'x1' } }, mirrored: false },
  { name: 'x-intent with a thesisSide', analysis: { source: 'x-intent', thesisSide: 'YES' }, mirrored: true },
  { name: 'own AI crypto market', analysis: { prediction: 'YES', oracle: { provider: 'coingecko', symbol: 'BTC' } }, mirrored: false },
  { name: 'empty source', analysis: { source: '' }, mirrored: false },
  { name: 'empty analysis', analysis: {}, mirrored: false },
];

describe('one mirrored-market rule', () => {
  it.each(cases)('page and keeper agree: $name', ({ analysis, mirrored }) => {
    expect(isMirroredVenueAnalysis(analysis as AnalysisLike)).toBe(mirrored);
    expect(isMirroredAnalysis(JSON.stringify(analysis))).toBe(mirrored);
  });

  it('keeps the legacy settlement marker: an old row with only a venue oracle provider is still mirrored', () => {
    expect(isMirroredAnalysis(JSON.stringify({ prediction: 'YES', oracle: { provider: 'polymarket' } }))).toBe(true);
  });

  it('treats unreadable or non-object analysis as not mirrored', () => {
    expect(isMirroredAnalysis('not json')).toBe(false);
    expect(isMirroredAnalysis('null')).toBe(false);
  });
});

describe('forecast job queries use the same rule', () => {
  const text = () => (mocks.query.mock.calls[0][0] as readonly string[]).join('?');

  it('the backfill enqueues only non-mirrored markets: venue source or thesisSide gets no job', async () => {
    mocks.query.mockResolvedValue([]);
    await enqueueEventForecastJobs();
    const sql = text();
    expect(sql).toContain("coalesce(nullif(m.analysis_json->>'source', ''), 'x-intent') = 'x-intent'");
    expect(sql).toContain("nullif(m.analysis_json->>'thesisSide', '') is null");
    expect(sql).not.toContain("not like '%\"thesisSide\"%'");
  });
});

describe('no old thesisSide-only check is left in any job query', () => {
  it.each([
    'src/lib/signal-intelligence/operations.ts', 'src/app/api/cron/index-v2/route.ts', 'src/app/api/cron/index-v2_1/route.ts',
  ])('%s', (file) => {
    const source = readFileSync(file, 'utf8');
    expect(source).not.toContain("not like '%\"thesisSide\"%'");
    expect(source).toContain("nullif(m.analysis_json->>'thesisSide', '') is null");
  });
});
