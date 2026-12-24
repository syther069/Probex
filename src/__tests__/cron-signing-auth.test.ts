import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authorizeCronRequest } from '@/lib/cron-auth';

// No route below may reach the database or a chain in these tests: auth must fail first.
vi.mock('@/lib/db', () => ({ getSql: () => { throw new Error('database must not be reached'); } }));

const READ = 'read-only-secret';
const SIGN = 'signing-secret';
const req = (secret?: string) => new Request('http://localhost/api/cron/x?network=testnet', {
  method: 'POST',
  headers: secret ? { authorization: `Bearer ${secret}` } : {},
});

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', READ);
  vi.stubEnv('CRON_SIGNING_SECRET', SIGN);
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
});
afterEach(() => vi.unstubAllEnvs());

describe('authorizeCronRequest', () => {
  it('read-only routes accept only CRON_SECRET', () => {
    expect(authorizeCronRequest(req(READ)).ok).toBe(true);
    expect(authorizeCronRequest(req(SIGN)).ok).toBe(false);
  });

  it('signing routes accept only CRON_SIGNING_SECRET', () => {
    expect(authorizeCronRequest(req(SIGN), { signing: true }).ok).toBe(true);
    expect(authorizeCronRequest(req(READ), { signing: true }).ok).toBe(false);
  });

  it('signing routes refuse to run when the signing secret is missing or equal to the read-only one', async () => {
    vi.stubEnv('CRON_SIGNING_SECRET', '');
    const missing = authorizeCronRequest(req(READ), { signing: true });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.response.status).toBe(503);
    vi.stubEnv('CRON_SIGNING_SECRET', READ);
    const same = authorizeCronRequest(req(READ), { signing: true });
    expect(same.ok).toBe(false);
    if (!same.ok) expect(same.response.status).toBe(503);
  });
});

describe('every route that can sign a transaction requires the signing secret', () => {
  const routes = [
    ['maintain', () => import('@/app/api/cron/maintain/route')],
    ['maintain-v2', () => import('@/app/api/cron/maintain-v2/route')],
    ['promote-live-markets', () => import('@/app/api/cron/promote-live-markets/route')],
    ['anchor-signals', () => import('@/app/api/cron/anchor-signals/route')],
    ['console-actions', () => import('@/app/api/cron/console-actions/route')],
    ['settle-v2', () => import('@/app/api/cron/settle-v2/route')],
    ['generate', () => import('@/app/api/cron/generate/route')],
    ['seed-external-liquidity', () => import('@/app/api/cron/seed-external-liquidity/route')],
    ['resolve', () => import('@/app/api/cron/resolve/route')],
  ] as const;

  it.each(routes)('%s rejects the read-only CRON_SECRET with 401', async (_name, load) => {
    const { POST } = await load() as { POST: (r: Request) => Promise<Response> };
    const response = await POST(req(READ));
    expect(response.status).toBe(401);
  });
});
