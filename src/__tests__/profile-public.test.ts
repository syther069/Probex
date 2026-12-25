import { beforeEach, describe, expect, it, vi } from 'vitest';

const s = vi.hoisted(() => ({ fields: null as unknown, down: false, portfolio: vi.fn(), v2_1: true }));
vi.mock('@/lib/profile-store', () => ({ readPublicFields: async () => { if (s.down) throw new Error('unavailable'); return s.fields; } }));
vi.mock('@/lib/wallet-portfolio', () => ({ loadWalletPortfolio: (...a: unknown[]) => s.portfolio(...a) }));
vi.mock('@/lib/contracts-v2_1', () => ({ get ARCSIGNAL_V2_1_ENABLED() { return s.v2_1; } }));

import type { MarketScope } from '@/lib/market-scope';
import { loadPublicProfile, loadPublicRecord, publicProfileOf, publicRecordOf } from '@/lib/profile-public';
import type { PublicFields } from '@/lib/profile-store';

const A = '0x1111111111111111111111111111111111111111';
const fields = (visibility: PublicFields['visibility'], over: Partial<PublicFields> = {}): PublicFields => ({
  username: 'sythe', bio: 'My bio', avatarUrl: 'https://i.ibb.co/a/b.png', xHandle: 'probex_x', discordName: 'sythe.dc', visibility, ...over,
});
const switches = Array.from({ length: 16 }, (_, n) => ({ profile: !!(n & 1), positions: !!(n & 2), history: !!(n & 4), links: !!(n & 8) }));
const position = { marketId: 'held', question: 'Held market' };
const entry = (marketId: string, status: string) => ({ marketId, status, final: !['open', 'waiting'].includes(status), sides: [], trades: [] });
const portfolio = {
  source: 'arc-chain', complete: true, unsaved: ['0xsecret'], positions: [position],
  history: ['open', 'waiting', 'won', 'refund', 'claimed', 'lost', 'refunded', 'sold'].map((status) => entry(status, status)),
};
const scope = { version: 'v2_1' } as MarketScope;
beforeEach(() => { s.fields = null; s.down = false; s.v2_1 = true; s.portfolio.mockReset().mockResolvedValue(portfolio); });

describe('publicProfileOf', () => {
  it.each(switches)('shows exactly what is on: %o', (v) => {
    const shown = publicProfileOf(fields(v));
    if (!Object.values(v).some(Boolean)) return expect(shown).toBeNull();
    // A hidden part is not in the answer at all, not even as an empty value.
    const text = JSON.stringify(shown);
    expect('about' in shown!).toBe(v.profile);
    expect('links' in shown!).toBe(v.links);
    for (const hidden of ['sythe"', 'My bio', 'i.ibb.co']) expect(text.includes(hidden), hidden).toBe(v.profile);
    for (const hidden of ['probex_x', 'sythe.dc']) expect(text.includes(hidden), hidden).toBe(v.links);
    expect(shown!.positions).toBe(v.positions);
    expect(shown!.history).toBe(v.history);
    return undefined;
  });

  it('drops anything it does not know, such as an email that should never have come this far', () => {
    const leaked = { ...fields({ profile: true, positions: true, history: true, links: true }), email: 'private.person@gmail.com', createdAt: 'x' };
    expect(JSON.stringify(publicProfileOf(leaked))).not.toMatch(/private\.person|createdAt|email/);
  });

  it('is nothing when the parts that are on are empty', () => {
    const empty = fields({ profile: true, positions: false, history: false, links: true }, { username: null, bio: '', avatarUrl: null, xHandle: null, discordName: null });
    expect(publicProfileOf(empty)).toBeNull();
  });
});

describe('loadPublicProfile', () => {
  it('answers the same for a private profile, a missing one and a database without the table', async () => {
    const missing = await loadPublicProfile(A);
    s.fields = fields({ profile: false, positions: false, history: false, links: false });
    const hidden = await loadPublicProfile(A);
    s.down = true;
    const down = await loadPublicProfile(A);
    expect([missing, hidden, down]).toEqual([null, null, null]);
  });
});

describe('publicRecordOf', () => {
  it('has both parts, one part or none, as chosen', () => {
    expect(publicRecordOf(portfolio as never, { positions: true, history: false })).toEqual({ positions: [position] });
    expect(publicRecordOf(portfolio as never, { positions: true, history: true })).toEqual({ positions: [position], history: portfolio.history });
    expect(JSON.stringify(publicRecordOf(portfolio as never, { positions: true, history: true }))).not.toContain('0xsecret');
  });

  it('leaves out the markets still held when open positions are hidden, because the history would give them away', () => {
    const shown = publicRecordOf(portfolio as never, { positions: false, history: true });
    expect(shown).not.toHaveProperty('positions');
    expect(shown.history?.map((h) => h.status)).toEqual(['claimed', 'lost', 'refunded', 'sold']);
  });
});

describe('loadPublicRecord', () => {
  it('does not read the wallet when nothing of it is shown', async () => {
    expect(await loadPublicRecord(scope, A, { positions: false, history: false })).toBeNull();
    expect(s.portfolio).not.toHaveBeenCalled();
  });
  it('says so when Arc or the index cannot be read, or the network has no such record', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    s.portfolio.mockRejectedValue(new Error('rpc'));
    expect(await loadPublicRecord(scope, A, { positions: true, history: true })).toBe('unavailable');
    s.portfolio.mockResolvedValue(portfolio); s.v2_1 = false;
    expect(await loadPublicRecord(scope, A, { positions: true, history: true })).toBe('unavailable');
    expect(await loadPublicRecord({ version: 'v3' } as MarketScope, A, { positions: true, history: true })).toBe('unavailable');
  });
});
