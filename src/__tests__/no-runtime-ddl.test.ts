import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Every SQL call (tagged template or sql.query) is captured so tests can assert no DDL runs at request time.
const sqlCalls: string[] = [];
vi.mock('@/lib/db', () => ({
  getSql: () => {
    const tag = (strings: TemplateStringsArray, ..._values: unknown[]) => {
      sqlCalls.push(strings.join('?'));
      return Promise.resolve([]);
    };
    (tag as unknown as { query: (text: string) => Promise<unknown[]> }).query = (text: string) => {
      sqlCalls.push(text);
      return Promise.resolve([]);
    };
    return tag;
  },
}));

import { POST as migrateIndex } from '@/app/api/cron/migrate-index/route';
import {
  listExternalSettlementsForReconciliation,
  listPromotedExternalSettlements,
  markExternalSettlementFailure,
  updateExternalSettlementOutcome,
  upsertExternalSettlementPromotion,
} from '@/lib/markets/externalSettlement';
import type { ArcSignalLiveMarket } from '@/lib/markets/liveMarketTypes';

const DDL = /\b(create\s+(table|index)|alter\s+table|drop\s+(table|index))\b/i;
const authorized = () => new Request('http://localhost/api/cron/migrate-index?network=mainnet', {
  method: 'POST',
  headers: { authorization: 'Bearer test-secret' },
});

beforeEach(() => {
  sqlCalls.length = 0;
  vi.stubEnv('CRON_SECRET', 'test-secret');
});
afterEach(() => vi.unstubAllEnvs());

describe('migrate-index route (schema changes only from reviewed migration files)', () => {
  it('skips without touching the database unless ENABLE_RUNTIME_MIGRATIONS=true', async () => {
    const response = await migrateIndex(authorized());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ skipped: true });
    expect(sqlCalls).toHaveLength(0);
  });

  it('still rejects unauthenticated calls first', async () => {
    const response = await migrateIndex(new Request('http://localhost/api/cron/migrate-index?network=mainnet', { method: 'POST' }));
    expect(response.status).toBe(401);
  });
});

describe('external settlement functions run no DDL', () => {
  const market = {
    id: 'polymarket:1', source: 'polymarket', category: 'politics', title: 'Q', question: 'Q', outcomes: ['YES', 'NO'],
    marketProbability: 0.5, sourceUrl: 'https://polymarket.com/event/q', externalMarketId: '1',
  } as ArcSignalLiveMarket;
  const id = `0x${'a'.repeat(64)}` as const;

  it.each([
    ['upsertExternalSettlementPromotion', () => upsertExternalSettlementPromotion({ liveMarket: market, arcMarketId: id, status: 'PROMOTED' } as never)],
    ['markExternalSettlementFailure', () => markExternalSettlementFailure(market, id, 'boom')],
    ['listPromotedExternalSettlements', () => listPromotedExternalSettlements(5)],
    ['listExternalSettlementsForReconciliation', () => listExternalSettlementsForReconciliation(5)],
    ['updateExternalSettlementOutcome', () => updateExternalSettlementOutcome({ liveMarketId: 'polymarket:1', status: 'SOURCE_PENDING' } as never)],
  ])('%s', async (_name, call) => {
    await call().catch(() => undefined);
    expect(sqlCalls.length).toBeGreaterThan(0);
    for (const text of sqlCalls) expect(text).not.toMatch(DDL);
  });
});
