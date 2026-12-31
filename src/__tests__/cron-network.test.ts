import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authorizeCronRequest } from '../lib/cron-auth';
import { closed } from './fixtures/closed';

function request(query: string, secret = 'read-secret') {
  return new Request(`http://localhost/api/cron/index${query}`, { headers: { authorization: `Bearer ${secret}` } });
}

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', 'read-secret');
  vi.stubEnv('CRON_SIGNING_SECRET', 'sign-secret');
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
});

afterEach(() => vi.unstubAllEnvs());

describe('cron routes and ?network=', () => {
  it('accepts the build network and returns it', () => {
    const result = authorizeCronRequest(request('?network=testnet'));
    expect(result).toMatchObject({ ok: true, network: 'testnet' });
  });

  it('returns 400 without a network', async () => {
    const result = authorizeCronRequest(request(''));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(400);
    expect(await result.response.json()).toEqual({ error: 'network is required: ?network=testnet or ?network=mainnet' });
  });

  it('returns 400 for an unknown network', () => {
    const result = authorizeCronRequest(request('?network=devnet'));
    expect(!result.ok && result.response.status).toBe(400);
  });

  it('checks the secret before the network, so an outsider learns nothing', () => {
    const result = authorizeCronRequest(request('', 'wrong'));
    expect(!result.ok && result.response.status).toBe(401);
  });

  it('refuses a network this deployment does not run jobs for', async () => {
    const result = authorizeCronRequest(request('?network=mainnet'));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(409);
  });

  it('refuses signing jobs for mainnet on our site too, which is a testnet build', () => {
    const result = authorizeCronRequest(request('?network=mainnet', 'sign-secret'), { signing: true });
    expect(!result.ok && result.response.status).toBe(409);
  });

  it('refuses signing jobs, and only those, while the network is closed', async () => {
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'mainnet');
    expect(authorizeCronRequest(request('?network=mainnet', 'sign-secret'), { signing: true })).toMatchObject({ ok: true, network: 'mainnet' });
    vi.resetModules(); vi.doMock('@/lib/networks', closed);
    const { authorizeCronRequest: whenClosed } = await import('@/lib/cron-auth');
    vi.doUnmock('@/lib/networks'); vi.resetModules();
    expect(whenClosed(request('?network=mainnet'))).toMatchObject({ ok: true, network: 'mainnet' });
    const result = whenClosed(request('?network=mainnet', 'sign-secret'), { signing: true });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(503);
    expect(await result.response.json()).toEqual({ error: 'Arc is in prelaunch; signing jobs are off' });
  });
});
