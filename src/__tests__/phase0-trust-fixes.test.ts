import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Every SQL call is captured; tests assert on the query text and bound values.
const sqlCalls: { text: string; values: unknown[] }[] = [];
vi.mock('@/lib/db', () => ({
  getSql: () => {
    const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
      sqlCalls.push({ text: strings.join('?'), values });
      return Promise.resolve([]);
    };
    (tag as unknown as { query: unknown }).query = () => {
      sqlCalls.push({ text: 'query()', values: [] });
      return Promise.resolve([]);
    };
    return tag;
  },
}));

import { externalMarketSnapshot, modalSideForToken } from '@/lib/markets/external-snapshot';
import { sideBuysYes } from '@/lib/market-insight';
import { formatCount, indexLagLabel, isCompromisedWallet, networkLabel, ownerLabel } from '@/lib/status-labels';
import {
  getExternalSettlementByArcMarketId,
  getExternalSettlementsByArcMarketIds,
  getExternalSettlementsByLiveIds,
} from '@/lib/markets/externalSettlement';
import { arcChain } from '@/lib/contracts';
import { GET as settleExternal } from '@/app/api/cron/settle-external-markets/route';
import { GET as seedExternal } from '@/app/api/cron/seed-external-liquidity/route';

beforeEach(() => { sqlCalls.length = 0; });
afterEach(() => vi.unstubAllEnvs());

describe('external market snapshot (no heuristic shown as AI)', () => {
  it('reads the leading side from the source price only', () => {
    expect(externalMarketSnapshot({ marketProbability: 0.83 })).toMatchObject({ leadingSide: 'YES', leadingPercent: 83 });
    expect(externalMarketSnapshot({ marketProbability: 0.004 })).toMatchObject({ leadingSide: 'NO', leadingPercent: 100 });
    expect(externalMarketSnapshot({ marketProbability: 0.5 })).toMatchObject({ leadingSide: null, leadingPercent: 50 });
  });

  it('returns no side for a missing or invalid price', () => {
    for (const p of [Number.NaN, -0.1, 1.2]) {
      expect(externalMarketSnapshot({ marketProbability: p })).toMatchObject({ leadingSide: null, leadingPercent: null });
    }
  });

  it('only says "Mirrored on Arc" when a settlement row with a market id exists', () => {
    expect(externalMarketSnapshot({ marketProbability: 0.6 }).settlementLabel).toBe('External odds - read only');
    const mirrored = externalMarketSnapshot({ marketProbability: 0.6, arcSettlement: { marketId: `0x${'1'.repeat(64)}`, status: 'OPEN' } });
    expect(mirrored).toMatchObject({ mirroredOnArc: true, settlementLabel: 'Mirrored on Arc' });
  });

  it.each([
    ['YES', 'YES'], ['YES', 'NO'], ['YES', undefined], ['YES', 'FADE'],
    ['NO', 'YES'], ['NO', 'NO'], ['NO', undefined], ['NO', 'FADE'],
  ] as const)('Buy %s maps to the modal side that buys that token (AI side %s)', (token, aiSide) => {
    const side = modalSideForToken(token, aiSide);
    expect(sideBuysYes(side, aiSide)).toBe(token === 'YES');
  });
});

describe('external settlement reads are scoped to the active chain', () => {
  it.each([
    ['by live ids', () => getExternalSettlementsByLiveIds(['polymarket:1'])],
    ['by arc market ids', () => getExternalSettlementsByArcMarketIds(['0xabc'])],
    ['by one arc market id', () => getExternalSettlementByArcMarketId('0xabc')],
  ])('%s never reads testnet or other-chain rows', async (_name, read) => {
    await read();
    expect(sqlCalls).toHaveLength(1);
    const [{ text, values }] = sqlCalls;
    expect(text).toMatch(/where chain_id = \?/);
    expect(text).not.toMatch(/or chain_id/);
    expect(text).not.toContain('5042002');
    expect(values[0]).toBe(BigInt(arcChain.id));
  });

  it('the display read also requires the Arc market to exist in the V2 index for the same chain', async () => {
    await getExternalSettlementsByLiveIds(['polymarket:1'], { onlyIndexedMarkets: true });
    const [{ text, values }] = sqlCalls;
    expect(text).toMatch(/exists \(\s*select 1 from markets_v2 m\s*where m\.chain_id = s\.chain_id/);
    expect(text).not.toMatch(/or chain_id/);
    expect(values[0]).toBe(BigInt(arcChain.id));
  });
});

describe('status page labels', () => {
  it('formats numbers the same for every visitor', () => {
    expect(formatCount(32761759n)).toBe('32,761,759');
  });

  it('names the configured network instead of a hard-coded testnet label', () => {
    expect(networkLabel({ testnet: false, chainId: 5042 })).toBe('Arc mainnet (chain 5042)');
    expect(networkLabel({ testnet: true, chainId: 5042002 })).toBe('Arc testnet (chain 5042002)');
  });

  it('does not show a negative lag when the index belongs to another network', () => {
    expect(indexLagLabel(100n, 26371979n)).toBe('Index belongs to another network');
    expect(indexLagLabel(1200n, 1000n)).toBe('200 blocks behind');
    expect(indexLagLabel(null, 1000n)).toBe('Unavailable');
  });

  it('flags the compromised V1 owner', () => {
    const leaked = '0x93c55fDC841835fB61b944C6970f334AD4A2A5d6';
    expect(isCompromisedWallet(leaked)).toBe(true);
    expect(ownerLabel(leaked, true)).toContain('compromised key; contract paused');
    expect(ownerLabel(leaked, false)).toContain('NOT paused');
    expect(ownerLabel('0x6a9daC65A1F05B766D448360EaE885F76391FC8c', true)).toBe('0x6a9daC65A1F05B766D448360EaE885F76391FC8c');
    expect(ownerLabel(null, null)).toBe('Unavailable');
  });
});

describe('external market crons are off by default', () => {
  // settle-external is read-only (CRON_SECRET); seed-external signs, so it takes CRON_SIGNING_SECRET.
  const secretFor = (name: string) => (name === 'seed-external-liquidity' ? 'test-signing-secret' : 'test-secret');
  const authorized = (name: string) => new Request('http://localhost/api/cron/x?network=testnet', { headers: { authorization: `Bearer ${secretFor(name)}` } });

  it.each([
    ['settle-external-markets', settleExternal, 'ENABLE_EXTERNAL_SETTLEMENT_SYNC'],
    ['seed-external-liquidity', seedExternal, 'ENABLE_EXTERNAL_LIQUIDITY_SEEDING'],
  ] as const)('%s skips without touching the database unless %s=true', async (name, handler, flag) => {
    vi.stubEnv('CRON_SECRET', 'test-secret');
    vi.stubEnv('CRON_SIGNING_SECRET', 'test-signing-secret');
    vi.stubEnv(flag, 'false');
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
    const response = await handler(authorized(name));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ skipped: true });
    expect(sqlCalls).toHaveLength(0);
  });

  it.each([
    ['settle-external-markets', settleExternal],
    ['seed-external-liquidity', seedExternal],
  ] as const)('%s still rejects unauthenticated calls first', async (_name, handler) => {
    vi.stubEnv('CRON_SECRET', 'test-secret');
    vi.stubEnv('CRON_SIGNING_SECRET', 'test-signing-secret');
    const response = await handler(new Request('http://localhost/api/cron/x'));
    expect(response.status).toBe(401);
  });
});
