import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MainnetStatus, { readMainnetStatus } from '@/app/status/MainnetStatus';

const U = 1_000_000n;
const good = { block: 39_300_000n, paused: false, limits: { order: 10n * U, market: 25n * U, total: 50n * U, totalLocked: 12n * U }, server: true };
const words = (status: Parameters<typeof MainnetStatus>[0]['status']) => renderToStaticMarkup(<MainnetStatus status={status} />).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
afterEach(() => vi.unstubAllEnvs());

describe('mainnet on the status page', () => {
  it('says what Arc and the server say now', () => {
    const said = words(good);
    expect(said).toContain('Arc mainnet');
    expect(said).toContain('real USDC');
    expect(said).toContain('Taking matches');
    expect(said).toContain('12.00 of 50.00 USDC');
    expect(said).toContain('Answers');
  });

  it('says paused, full and silent', () => {
    expect(words({ ...good, paused: true })).toContain('Paused');
    expect(words({ ...good, limits: { ...good.limits, totalLocked: 50n * U } })).toContain('Full');
    expect(words({ ...good, server: false })).toContain('Does not answer');
  });

  it('never makes up a number it could not read', () => {
    const said = words({ block: null, paused: null, limits: null, server: false });
    expect(said.match(/Unavailable/g)!.length).toBeGreaterThanOrEqual(3);
    expect(said).not.toMatch(/0\.00/);
  });

  it('is not asked for while the site has one network', async () => {
    vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'false'); vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
    const fetched = vi.fn(); vi.stubGlobal('fetch', fetched);
    expect(await readMainnetStatus()).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
