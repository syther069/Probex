import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { text: string; values: unknown[] }[] = [];
let nextResult: Record<string, unknown>[] | Error = [];
vi.mock('@/lib/db', () => ({
  getSql: () => (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join('?'), values });
    return nextResult instanceof Error ? Promise.reject(nextResult) : Promise.resolve(nextResult);
  },
}));
vi.mock('@/lib/contracts', () => ({ arcChain: { id: 5042002 } }));

import { GET } from '@/app/api/x-intents/by-market/[marketId]/route';

const MARKET = `0x${'ab'.repeat(32)}`;
const call = (marketId: string) => GET(new Request(`http://localhost/api/x-intents/by-market/${marketId}`), { params: Promise.resolve({ marketId }) });

beforeEach(() => { vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet'); calls.length = 0; nextResult = []; vi.spyOn(console, 'warn').mockImplementation(() => {}); });

describe('GET /api/x-intents/by-market/[marketId]', () => {
  it('rejects a market id that is not a bytes32 hex id, without touching the database', async () => {
    for (const bad of ['abc', `0x${'ab'.repeat(31)}`, `0x${'zz'.repeat(32)}`, `${MARKET}'; drop table x;`]) {
      const response = await call(bad);
      expect(response.status).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  it('scopes the read by chain and market id', async () => {
    await call(MARKET);
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toMatch(/from x_intents/);
    expect(calls[0].text).toMatch(/chain_id = \?/);
    expect(calls[0].text).toMatch(/published_market_id = \?/);
    expect(calls[0].values).toEqual([5042002, MARKET]);
  });

  it('returns the live heat, peak, flags and status', async () => {
    nextResult = [{ heat: 31.5, peak_heat: 72, heat_flags: ['coordinated'], status: 'published' }];
    const response = await call(MARKET);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ live: { heat: 31.5, peakHeat: 72, heatFlags: ['coordinated'], status: 'published', activityState: null } });
  });

  it('returns live null when no intent was published as this market', async () => {
    const response = await call(MARKET);
    expect(await response.json()).toEqual({ live: null });
  });

  it('returns live null when the x_intents table does not exist yet (migration 014 not applied)', async () => {
    nextResult = Object.assign(new Error('relation "x_intents" does not exist'), { code: '42P01' });
    const response = await call(MARKET);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ live: null });
  });

  it('returns live null on any other database error too (display only)', async () => {
    nextResult = new Error('connection reset');
    const response = await call(MARKET);
    expect(await response.json()).toEqual({ live: null });
  });

  it('drops unknown flags and coerces numeric strings', async () => {
    nextResult = [{ heat: '40', peak_heat: '50', heat_flags: ['spike', 7, 'other'], status: 'published' }];
    expect(await (await call(MARKET)).json()).toEqual({ live: { heat: 40, peakHeat: 50, heatFlags: ['spike'], status: 'published', activityState: null } });
  });

  it('passes the activity state through when migration 016 has stored one', async () => {
    nextResult = [{ heat: 20, peak_heat: 60, heat_flags: [], status: 'published', activity_state: 'stale' }];
    expect((await (await call(MARKET)).json()).live.activityState).toBe('stale');
  });
});
