import { afterEach, describe, expect, it, vi } from 'vitest';

const V2 = '0x1111111111111111111111111111111111111111';
const V21 = '0x2222222222222222222222222222222222222222';
const ROUTER = '0x3333333333333333333333333333333333333333';

async function availability(env: Record<string, string>) {
  vi.resetModules();
  for (const key of [
    'NEXT_PUBLIC_ENABLE_V2', 'NEXT_PUBLIC_ARCSIGNAL_V2_FACTORY_ADDRESS', 'NEXT_PUBLIC_ARCSIGNAL_V2_DEPLOYMENT_BLOCK',
    'NEXT_PUBLIC_ENABLE_V2_1', 'NEXT_PUBLIC_ARCSIGNAL_V2_1_FACTORY_ADDRESS', 'NEXT_PUBLIC_ARCSIGNAL_V2_1_ROUTER_ADDRESS',
    'NEXT_PUBLIC_ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK',
  ]) vi.stubEnv(key, '');
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  return (await import('@/lib/v2-repository')).v2Availability();
}

const v21Env = {
  NEXT_PUBLIC_ENABLE_V2_1: 'true', NEXT_PUBLIC_ARCSIGNAL_V2_1_FACTORY_ADDRESS: V21,
  NEXT_PUBLIC_ARCSIGNAL_V2_1_ROUTER_ADDRESS: ROUTER, NEXT_PUBLIC_ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK: '100',
};
const v2Env = {
  NEXT_PUBLIC_ENABLE_V2: 'true', NEXT_PUBLIC_ARCSIGNAL_V2_FACTORY_ADDRESS: V2, NEXT_PUBLIC_ARCSIGNAL_V2_DEPLOYMENT_BLOCK: '50',
};

describe('v2Availability: markets_v2 read path', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  it('is off when neither V2 nor V2.1 is configured', async () => {
    expect(await availability({})).toMatchObject({ enabled: false, factoryAddress: null });
  });

  it('is on with only V2.1 configured, and reports the V2.1 factory', async () => {
    const a = await availability(v21Env);
    expect(a.enabled).toBe(true);
    expect(a.factoryAddress?.toLowerCase()).toBe(V21);
  });

  it('is on with only V2 configured', async () => {
    const a = await availability(v2Env);
    expect(a.enabled).toBe(true);
    expect(a.factoryAddress?.toLowerCase()).toBe(V2);
  });

  it('prefers the V2 factory when both are configured', async () => {
    const a = await availability({ ...v2Env, ...v21Env });
    expect(a.enabled).toBe(true);
    expect(a.factoryAddress?.toLowerCase()).toBe(V2);
  });
});
