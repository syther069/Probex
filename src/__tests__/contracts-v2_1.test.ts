import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ARCSIGNAL_FACTORY_V2_1_ABI, ARCSIGNAL_MARKET_V2_1_ABI, ARCSIGNAL_ROUTER_V2_1_ABI, SETTLEMENT_ORACLE_V2_1_ABI,
} from '@/lib/contracts-v2_1-abis';

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
const names = (abi: readonly { type: string; name?: string }[], type: string) => abi.filter((x) => x.type === type).map((x) => x.name);

describe('V2.1 ABIs (generated from the Foundry build)', () => {
  it('carry the V2.1 functions and events the app and indexer use', () => {
    expect(names(ARCSIGNAL_FACTORY_V2_1_ABI, 'function')).toEqual(expect.arrayContaining(['createMarket', 'batchCloseEarly', 'isRegisteredMarket']));
    expect(names(ARCSIGNAL_FACTORY_V2_1_ABI, 'event')).toEqual(expect.arrayContaining(['MarketCreatedV2_1', 'DefaultAdminTransferScheduled']));
    expect(names(ARCSIGNAL_MARKET_V2_1_ABI, 'function')).toEqual(expect.arrayContaining(['tradingCutoff', 'closedEarlyAt', 'tradingOpen', 'protocolFeeFor']));
    expect(names(ARCSIGNAL_MARKET_V2_1_ABI, 'event')).toContain('MarketClosedEarly');
    expect(names(ARCSIGNAL_ROUTER_V2_1_ABI, 'function')).toEqual(expect.arrayContaining(['buy', 'sell', 'buyWithAuthorization', 'quoteBuy']));
    expect(names(SETTLEMENT_ORACLE_V2_1_ABI, 'event')).toEqual(expect.arrayContaining(['DisputeBondHeld', 'HeldBondReleased', 'OwnershipTransferStarted']));
  });
});

describe('V2.1 config', () => {
  const load = () => import('@/lib/contracts-v2_1');

  it('is off unless the flag and all addresses are set', async () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_V2_1', 'true');
    vi.stubEnv('NEXT_PUBLIC_ARCSIGNAL_V2_1_FACTORY_ADDRESS', `0x${'1'.repeat(40)}`);
    expect((await load()).ARCSIGNAL_V2_1_ENABLED).toBe(false);
    vi.resetModules();
    vi.stubEnv('NEXT_PUBLIC_ARCSIGNAL_V2_1_ROUTER_ADDRESS', `0x${'2'.repeat(40)}`);
    vi.stubEnv('NEXT_PUBLIC_ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK', '123');
    const on = await load();
    expect(on.ARCSIGNAL_V2_1_ENABLED).toBe(true);
    expect(on.ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK).toBe(123n);
    vi.resetModules();
    vi.stubEnv('NEXT_PUBLIC_ENABLE_V2_1', 'false');
    expect((await load()).ARCSIGNAL_V2_1_ENABLED).toBe(false);
  });

  it('tells V2.1 markets apart by their trading cutoff', async () => {
    const { isV2_1Market } = await load();
    expect(isV2_1Market({ tradingCutoff: 900 })).toBe(true);
    expect(isV2_1Market({ tradingCutoff: null })).toBe(false);
    expect(isV2_1Market({})).toBe(false);
  });

  it('times V2.1 markets: cutoff 15 min (crypto) or 60 min (mirrored); void after the proposal window + liveness + 48 h + grace', async () => {
    const { v2_1Timing } = await load();
    // voidAfter = close + proposal window + liveness + arbitration window + grace, so a proposal can be made for the
    // whole proposal window (crypto 6 h, mirrored 14 days) and still leave its dispute and arbitration time.
    expect(v2_1Timing({ closeTime: 1_000_000n, liveness: 7_200n, kind: 'crypto' })).toEqual({ tradingCutoff: 900n, voidAfter: 1_000_000n + 21_600n + 7_200n + 172_800n + 7_200n });
    expect(v2_1Timing({ closeTime: 1_000_000n, liveness: 7_200n, kind: 'mirrored' }).voidAfter).toBe(1_000_000n + 1_209_600n + 7_200n + 172_800n + 7_200n);
    expect(v2_1Timing({ closeTime: 1_000_000n, liveness: 7_200n, kind: 'mirrored' }).tradingCutoff).toBe(3_600n);
  });

  it('times X Intent event markets: cutoff 60 min, 7-day proposal window, 24 h liveness on oracle policy 2', async () => {
    const { v2_1Timing, V2_1_EVENT_LIVENESS_SECONDS, V2_1_ORACLE_POLICY } = await load();
    expect(V2_1_EVENT_LIVENESS_SECONDS).toBe(86_400n);
    expect(V2_1_ORACLE_POLICY).toEqual({ crypto: { id: 1, version: 1 }, event: { id: 2, version: 1, minBond: 50_000_000n } });
    expect(v2_1Timing({ closeTime: 1_000_000n, liveness: 86_400n, kind: 'event' })).toEqual({
      tradingCutoff: 3_600n, voidAfter: 1_000_000n + 604_800n + 86_400n + 172_800n + 7_200n,
    });
  });
});
