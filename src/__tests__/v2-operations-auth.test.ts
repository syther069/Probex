import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST as indexV2 } from '@/app/api/cron/index-v2/route';
import { POST as maintainV2 } from '@/app/api/cron/maintain-v2/route';

afterEach(() => vi.unstubAllEnvs());

describe('V2 operational route authorization and deployment gates', () => {
  // index-v2 is read-only (CRON_SECRET); maintain-v2 signs, so it takes CRON_SIGNING_SECRET.
  const stubSecrets = () => { vi.stubEnv('CRON_SECRET', 'test-secret'); vi.stubEnv('CRON_SIGNING_SECRET', 'test-signing-secret'); };

  it.each([
    ['index', indexV2],
    ['maintenance', maintainV2],
  ])('rejects unauthenticated %s calls before chain or database access', async (_name, handler) => {
    stubSecrets();
    const response = await handler(new Request('http://localhost/api/cron/v2', { method: 'POST' }));
    expect(response.status).toBe(401);
  });

  it.each([
    ['index', indexV2, 'test-secret'],
    ['maintenance', maintainV2, 'test-signing-secret'],
  ])('safely skips authorized %s calls before a verified V2 deployment is configured', async (_name, handler, secret) => {
    stubSecrets();
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
    const response = await handler(new Request('http://localhost/api/cron/v2?network=testnet', {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}` },
    }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ skipped: true });
  });
});
