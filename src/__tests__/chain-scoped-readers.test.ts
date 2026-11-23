import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { text: string; values: unknown[] }[] = [];
let nextRows: Record<string, unknown>[] = [];
vi.mock('@/lib/db', () => ({
  getSql: () => (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join('?'), values });
    return Promise.resolve(nextRows);
  },
}));

import { arcChain } from '@/lib/contracts';
import { getIndexedTotals, getIndexedMarkets } from '@/lib/indexed-markets';
import { getPulseCandidates } from '@/lib/x-pulse';
import { getEvidenceCandidates } from '@/lib/evidence';
import { buildMarketAnalytics } from '@/lib/market-analytics';

beforeEach(() => { calls.length = 0; nextRows = []; });

/** Every template literal in src that reads markets_index must scope it by chain. */
describe('structural guard: no markets_index read without chain scope', () => {
  const files = execSync('git ls-files src', { encoding: 'utf8' }).split('\n')
    .filter((f) => /\.(ts|tsx)$/.test(f) && !f.includes('__tests__') && !f.endsWith('signal-intelligence/schema.ts'));
  const offenders: string[] = [];
  for (const file of files) {
    const text = readFileSync(join(process.cwd(), file), 'utf8');
    const re = /\b(from|join)\s+markets_index\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const start = text.lastIndexOf('`', m.index);
      const end = text.indexOf('`', m.index);
      const template = text.slice(start, end);
      if (!/chain_id/.test(template)) offenders.push(`${file}:${text.slice(0, m.index).split('\n').length}`);
    }
  }
  it('finds every reader scoped (offenders listed if not)', () => {
    expect(offenders).toEqual([]);
  });
});

describe('getIndexedTotals: one SQL aggregate over the whole chain, no LIMIT', () => {
  it('filters by the active chain and has no row cap', async () => {
    nextRows = [{ total: 7, open: 2, due: 1, resolved: 5, cancelled: 1, follow_pool: '3000000', fade_pool: '1500000', eligible: 4, correct: 3 }];
    const totals = await getIndexedTotals(arcChain.id);
    const [{ text, values }] = calls;
    expect(text).toMatch(/where chain_id = \?/);
    expect(text).not.toMatch(/\blimit\b/i);
    expect(values).toContain(arcChain.id);
    expect(totals).toEqual({
      totalMarkets: 7, openMarkets: 2, dueMarkets: 1, resolvedMarkets: 5, cancelledMarkets: 1,
      followPoolUsdc: 3, fadePoolUsdc: 1.5, poolValueUsdc: 4.5, accuracyEligible: 4, accuracyCorrect: 3,
    });
  });
});

describe('list and queue readers pass the active chain', () => {
  it.each([
    ['getIndexedMarkets', () => getIndexedMarkets(10, 0)],
    ['getPulseCandidates', () => getPulseCandidates(5)],
    ['getEvidenceCandidates', () => getEvidenceCandidates(3)],
  ])('%s', async (_name, read) => {
    await read().catch(() => undefined);
    expect(calls[0]?.values).toContain(arcChain.id);
  });
});

describe('analytics headline numbers come from totals when given', () => {
  it('replaces the 160-row sums with the chain-wide totals', () => {
    const snapshot = { markets: [], source: 'neon', complete: true, fetchedAt: 0 } as never;
    const result = buildMarketAnalytics(snapshot, {
      totalMarkets: 1114, openMarkets: 46, dueMarkets: 3, resolvedMarkets: 1042, cancelledMarkets: 12,
      followPoolUsdc: 200, fadePoolUsdc: 98.9, poolValueUsdc: 298.9, accuracyEligible: 10, accuracyCorrect: 7,
    });
    expect(result.stats).toMatchObject({
      totalMarkets: 1114, activeMarkets: 46, pendingCount: 46, resolvedCount: 1042, cancelledCount: 12,
      totalVolume: 298.9, aiAccuracy: 70,
    });
  });
});
