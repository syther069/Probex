import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
const V2 = `0x${'a'.repeat(40)}`;
const V21 = `0x${'b'.repeat(40)}`;
const env = (v21: boolean) => {
  vi.stubEnv('NEXT_PUBLIC_ARCSIGNAL_V2_FACTORY_ADDRESS', V2);
  vi.stubEnv('NEXT_PUBLIC_ARCSIGNAL_V2_DEPLOYMENT_BLOCK', '1');
  vi.stubEnv('NEXT_PUBLIC_ENABLE_V2_1', v21 ? 'true' : 'false');
  vi.stubEnv('NEXT_PUBLIC_ARCSIGNAL_V2_1_FACTORY_ADDRESS', V21);
  vi.stubEnv('NEXT_PUBLIC_ARCSIGNAL_V2_1_ROUTER_ADDRESS', `0x${'c'.repeat(40)}`);
  vi.stubEnv('NEXT_PUBLIC_ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK', '2');
};

describe('creationTarget: which factory new markets go to', () => {
  it('V2 exactly as today when V2.1 is off (no cutoff field, same timing)', async () => {
    env(false);
    const { creationTarget } = await import('@/lib/v2-creation-target');
    const t = creationTarget()!;
    expect(t.generation).toBe('v2');
    expect(t.address).toBe(V2);
    expect(t.createdEvent).toBe('MarketCreatedV2');
    expect(t.timing(1_000_000n, 'crypto')).toEqual({ liveness: 3_600n, voidAfter: 1_000_000n + 3_600n + 7_200n, extraParams: {} });
  });

  it('V2.1 when enabled: 2 h liveness, 48 h arbitration window, cutoff 15 min crypto / 60 min mirrored', async () => {
    env(true);
    const { creationTarget } = await import('@/lib/v2-creation-target');
    const t = creationTarget()!;
    expect(t.generation).toBe('v2.1');
    expect(t.address).toBe(V21);
    expect(t.createdEvent).toBe('MarketCreatedV2_1');
    expect(t.timing(1_000_000n, 'crypto')).toEqual({
      // close + 6 h proposal window + liveness + 48 h arbitration + 2 h grace (review I2)
      liveness: 7_200n, voidAfter: 1_000_000n + 21_600n + 7_200n + 172_800n + 7_200n, extraParams: { tradingCutoff: 900n },
    });
    expect(t.timing(1_000_000n, 'mirrored').extraParams).toEqual({ tradingCutoff: 3_600n });
  });

  it('V2.1 event markets (X Intents): 6 h liveness by default (policy 2 version 2), 60 min cutoff, 7-day proposal window', async () => {
    env(true);
    const { creationTarget } = await import('@/lib/v2-creation-target');
    const t = creationTarget()!;
    expect(t.timing(1_000_000n, 'event')).toEqual({
      liveness: 21_600n, voidAfter: 1_000_000n + 604_800n + 21_600n + 172_800n + 7_200n, extraParams: { tradingCutoff: 3_600n },
    });
  });

  it('a liveness override reaches both liveness and voidAfter', async () => {
    env(true);
    const { creationTarget } = await import('@/lib/v2-creation-target');
    const t = creationTarget()!;
    expect(t.timing(1_000_000n, 'event', { liveness: 172_800n })).toEqual({
      liveness: 172_800n, voidAfter: 1_000_000n + 604_800n + 172_800n + 172_800n + 7_200n, extraParams: { tradingCutoff: 3_600n },
    });
    expect(t.timing(1_000_000n, 'crypto', { liveness: 10_800n }).voidAfter).toBe(1_000_000n + 21_600n + 10_800n + 172_800n + 7_200n);
  });
});
