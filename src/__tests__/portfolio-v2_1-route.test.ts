import { beforeEach, describe, expect, it, vi } from 'vitest';

const WALLET = '0x1111111111111111111111111111111111111111';
const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const s = vi.hoisted(() => ({ enabled: true, load: vi.fn() }));
vi.mock('@/lib/contracts-v2_1', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get ARCSIGNAL_V2_1_ENABLED() { return s.enabled; },
}));
vi.mock('@/lib/wallet-portfolio', () => ({ loadWalletPortfolio: s.load }));
const { GET } = await import('@/app/api/portfolio/v2_1/route');
const call = (query: string) => GET(new Request(`https://probex.test/api/portfolio/v2_1?${query}`));

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  s.enabled = true;
  s.load.mockReset().mockResolvedValue({ source: 'arc-chain', complete: true, positions: ['p'], history: ['h'], unsaved: [] });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

/** What the loader does is in wallet-portfolio.test.ts. */
describe('GET /api/portfolio/v2_1', () => {
  it('rejects a missing or malformed address before reading anything', async () => {
    for (const bad of ['', '0x123', `${WALLET}ff`, "0x1';select 1"]) expect((await call(`address=${encodeURIComponent(bad)}`)).status).toBe(400);
    expect(s.load).not.toHaveBeenCalled();
  });
  it('returns an empty list when V2.1 is not enabled', async () => {
    s.enabled = false;
    expect(await (await call(`address=${WALLET}`)).json()).toMatchObject({ enabled: false, positions: [], history: [] });
    expect(s.load).not.toHaveBeenCalled();
  });
  it('gives the positions and the history of that wallet, never from a cache', async () => {
    const response = await call(`address=${WALLET}`);
    expect(await response.json()).toMatchObject({ enabled: true, source: 'arc-chain', positions: ['p'], history: ['h'], fetchedAt: expect.any(String) });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(s.load).toHaveBeenCalledWith(expect.objectContaining({ network: 'testnet', version: 'v2_1' }), WALLET, { hashes: [] });
  });
  it('passes on at most 5 real transaction hashes', async () => {
    await call(`address=${WALLET}&tx=${[1, 2, 3, 4, 5, 6].map(hash).join(',')}`);
    expect(s.load.mock.calls[0][2]).toEqual({ hashes: [1, 2, 3, 4, 5].map(hash) });
    await call(`address=${WALLET}&tx=0x12,,${hash(9)},${hash(8)}0`);
    expect(s.load.mock.calls[1][2]).toEqual({ hashes: [hash(9)] });
  });
  it('says it is unavailable instead of showing an empty portfolio', async () => {
    s.load.mockRejectedValue(new Error('no database'));
    const response = await call(`address=${WALLET}`);
    expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ source: 'unavailable', complete: false, error: 'Portfolio is temporarily unavailable' });
  });
});
