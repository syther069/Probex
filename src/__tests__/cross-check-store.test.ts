import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { text: string; values: unknown[] }[] = [];
let nextRows: Record<string, unknown>[] = [];
vi.mock('@/lib/db', () => ({
  getSql: () => (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join('?').replace(/\s+/g, ' '), values });
    return Promise.resolve(nextRows);
  },
}));

import { getCrossCheck, storeCrossCheck } from '@/lib/v2-settlement-store';

beforeEach(() => { calls.length = 0; nextRows = []; });

describe('close_cross_checks store', () => {
  it('stores the first observation per market and provider, never overwriting', async () => {
    nextRows = [{ market_id: 'm' }];
    expect(await storeCrossCheck('m', 100, { provider: 'pyth', symbol: 'btc', price: 59815, observedAt: 110 })).toBe(true);
    expect(calls[0].text).toMatch(/insert into close_cross_checks/);
    expect(calls[0].text).toMatch(/on conflict \(market_id, provider\) do nothing/);
    expect(calls[0].values).toContain('BTC');
  });

  it('reads Pyth first, then Chainlink', async () => {
    nextRows = [{ provider: 'pyth', symbol: 'BTC', price: 59815, observed_at: 110 }];
    expect(await getCrossCheck('m')).toEqual({ provider: 'pyth', symbol: 'BTC', price: 59815, observedAt: 110 });
    expect(calls[0].text).toMatch(/order by \(provider = 'pyth'\) desc/);
    nextRows = [];
    expect(await getCrossCheck('m')).toBeNull();
  });
});
