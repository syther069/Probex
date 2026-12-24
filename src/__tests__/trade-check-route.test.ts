import { beforeEach, describe, expect, it, vi } from 'vitest';

const s = vi.hoisted(() => ({ live: true, version: 'v3', spent: vi.fn() }));
vi.mock('@/lib/market-scope', () => ({ marketScope: (network: string) => ({ network, version: s.version, live: s.live }) }));
vi.mock('@/lib/router-trades', () => ({ spentInLastDay: s.spent }));
const { GET } = await import('@/app/api/trade-check/route');
const { fetchBuyCheck } = await import('@/lib/buy-check');

const ME = '0x1111111111111111111111111111111111111111';
const call = (address = ME, country?: string) => GET(new Request(`https://probex.test/api/trade-check?address=${address}`, { headers: country ? { 'x-vercel-ip-country': country } : {} }));

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'mainnet'); vi.stubEnv('TRADE_BLOCKED_COUNTRIES_MAINNET', ''); vi.stubEnv('TRADE_BLOCKED_COUNTRIES', 'IN');
  s.live = true; s.version = 'v3'; s.spent.mockReset().mockResolvedValue(12_000_000n);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('GET /api/trade-check', () => {
  it('gives the amount bought today, never cached, with the country setting off by default', async () => {
    const response = await call(ME, 'KP');
    expect(await response.json()).toEqual({ blocked: false, spentRaw: '12000000' });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(s.spent).toHaveBeenCalledWith('mainnet', ME);
  });
  it('blocks a listed country and lets others through', async () => {
    vi.stubEnv('TRADE_BLOCKED_COUNTRIES_MAINNET', 'KP,IR');
    expect(await (await call(ME, 'KP')).json()).toEqual({ blocked: true, spentRaw: '0' });
    expect(await (await call(ME, 'IN')).json()).toMatchObject({ blocked: false });
    expect(await (await call(ME)).json()).toMatchObject({ blocked: true });
  });
  it('is an error, not "allowed", when the setting is wrong or Arc cannot be read', async () => {
    vi.stubEnv('TRADE_BLOCKED_COUNTRIES_MAINNET', 'Iran');
    expect((await call(ME, 'IN')).status).toBe(503);
    vi.stubEnv('TRADE_BLOCKED_COUNTRIES_MAINNET', '');
    s.spent.mockRejectedValue(new Error('429'));
    expect((await call()).status).toBe(503);
  });
  it('answers nothing in prelaunch, on V2.1, or for something that is not a wallet', async () => {
    s.live = false; expect((await call()).status).toBe(404);
    s.live = true; s.version = 'v2_1'; expect((await call()).status).toBe(404);
    expect((await call('0x12')).status).toBe(400);
    expect(s.spent).not.toHaveBeenCalled();
  });
});

describe('fetchBuyCheck', () => {
  const reply = (body: unknown, status = 200) => vi.stubGlobal('fetch', vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })));
  it('reads the answer', async () => {
    reply({ blocked: false, spentRaw: '5' });
    expect(await fetchBuyCheck('mainnet', ME)).toEqual({ blocked: false, spent: 5n });
  });
  it.each([['an error', { error: 'x' }, 503], ['a page instead of an answer', '<html>', 200], ['a missing amount', { blocked: false }, 200], ['a strange amount', { blocked: false, spentRaw: '-1' }, 200]])('throws on %s', async (_n, body, status) => {
    reply(body, status);
    await expect(fetchBuyCheck('mainnet', ME)).rejects.toThrow(/could not be checked/);
  });
});
