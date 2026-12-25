import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const s = vi.hoisted(() => ({
  rows: new Map<string, Record<string, unknown>>(), sql: 0, fail: null as null | (() => never),
  v1: new Map<string, { username: string; bio: string; avatarUrl: string }>(), v1Down: false, wrote: [] as string[],
}));
const read = async ({ functionName, args }: { functionName: string; args: string[] }) => {
  if (s.v1Down) throw new Error('rpc');
  if (functionName === 'getProfile') return s.v1.get(args[0].toLowerCase()) ?? { username: '', bio: '', avatarUrl: '' };
  return [...s.v1].find(([, p]) => p.username === args[0])?.[0] ?? '0x0000000000000000000000000000000000000000';
};
vi.mock('@/lib/contracts', () => ({ ARCSIGNAL_ADDRESS: '0x4f33115000000000000000000000000000000001', ARCSIGNAL_ABI: [], publicClient: { readContract: (a: never) => read(a) } }));
// A small stand-in for the profiles table: the three statements the store sends.
vi.mock('@/lib/accounts-db', () => ({
  getAccountsSql: () => async (strings: TemplateStringsArray, ...v: unknown[]) => {
    const text = strings.join('?');
    s.sql += 1;
    if (s.fail) s.fail();
    if (/^\s*select/.test(text)) return s.rows.has(String(v[0])) ? [s.rows.get(String(v[0]))] : [];
    if (/^\s*insert/.test(text)) {
      const [address, username, bio, avatar_url, x_handle, discord_name, email, ...show] = v;
      if (username && [...s.rows].some(([a, r]) => a !== address && r.username === username)) throw Object.assign(new Error('dup'), { code: '23505', constraint: 'profiles_username_key' });
      const old = s.rows.get(String(address));
      const [p, q, h, l] = show;
      const row = {
        username, bio, avatar_url, x_handle, discord_name, email, public_profile: p ?? old?.public_profile ?? false, public_positions: q ?? old?.public_positions ?? false,
        public_history: h ?? old?.public_history ?? false, public_links: l ?? old?.public_links ?? false,
      };
      s.rows.set(String(address), row); s.wrote.push(String(address));
      return [row];
    }
    const [public_profile, public_positions, public_history, public_links, address] = v;
    const old = s.rows.get(String(address));
    if (!old) return [];
    const row = { ...old, public_profile, public_positions, public_history, public_links };
    s.rows.set(String(address), row); s.wrote.push(String(address));
    return [row];
  },
}));

import { GET, PATCH, PUT } from '@/app/api/profile/route';
import { sessionCookieValue, SESSION_MAX_AGE_SECONDS } from '@/lib/account-session';
import { emptyDraft, NOTHING_PUBLIC } from '@/lib/profile-rules';

const A = '0x1111111111111111111111111111111111111111' as const;
const B = '0x2222222222222222222222222222222222222222' as const;
const EMAIL = 'private.person@gmail.com';
const now = () => new Date();
const cookieOf = (address: typeof A | typeof B) => sessionCookieValue(address, now());
const request = (method: string, cookie: string | null, body?: unknown, address = A as string) => new Request(
  method === 'GET' ? `http://localhost/api/profile?address=${address}` : 'http://localhost/api/profile',
  { method, headers: { ...(cookie ? { cookie: `probex_session=${cookie}` } : {}), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) },
);
const get = (cookie: string | null, address: string = A) => GET(request('GET', cookie, undefined, address));
const put = (cookie: string | null, body: unknown) => PUT(request('PUT', cookie, body));
const patch = (cookie: string | null, body: unknown) => PATCH(request('PATCH', cookie, body));
const draft = { ...emptyDraft(), username: 'sythe', bio: 'Hi', email: EMAIL };
const all = { profile: true, positions: true, history: true, links: true };

beforeEach(() => {
  s.rows.clear(); s.v1.clear(); s.wrote = []; s.sql = 0; s.fail = null; s.v1Down = false;
  vi.stubEnv('ACCOUNT_SESSION_SECRET', 'x'.repeat(40));
  vi.stubEnv('NEXT_PUBLIC_ENABLE_PROBEX_ACCOUNTS', 'false');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe('who may read and change a profile', () => {
  const cookies: Record<string, () => string | null> = {
    no: () => null,
    'a forged': () => cookieOf(A).replace(/.$/, (c) => (c === '0' ? '1' : '0')),
    'an expired': () => sessionCookieValue(A, new Date(Date.now() - (SESSION_MAX_AGE_SECONDS + 1) * 1000)),
    "another wallet's": () => cookieOf(B),
  };

  it.each(Object.keys(cookies))('refuses %s session, before the database is asked', async (name) => {
    const cookie = cookies[name];
    await put(cookieOf(A), { address: A, profile: draft });
    s.sql = 0; s.wrote = [];
    for (const res of [await get(cookie()), await put(cookie(), { address: A, profile: { ...draft, bio: 'mine now' } }), await patch(cookie(), { address: A, visibility: all })]) {
      expect(res.status).toBe(401);
      expect(await res.text()).not.toContain('private.person');
    }
    expect(s.sql).toBe(0);
    expect(s.wrote).toEqual([]);
  });

  it('refuses a write that names another address than the session, so a switched wallet never edits the last one', async () => {
    expect((await put(cookieOf(A), { address: B, profile: draft })).status).toBe(401);
    expect((await patch(cookieOf(A), { address: B, visibility: all })).status).toBe(401);
    expect((await put(cookieOf(A), { profile: draft })).status).toBe(401);
    expect(s.rows.size).toBe(0);
  });

  it('gives the owner the email, and never lets a cache keep it', async () => {
    const saved = await put(cookieOf(A), { address: A, profile: draft });
    expect(saved.status).toBe(200);
    expect((await saved.json()).profile.email).toBe(EMAIL);
    const res = await get(cookieOf(A));
    expect((await res.json()).profile.email).toBe(EMAIL);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('is off without a session secret', async () => {
    vi.stubEnv('ACCOUNT_SESSION_SECRET', '');
    for (const res of [await get(null), await put(null, {}), await patch(null, {})]) { expect(res.status).toBe(503); expect((await res.json()).code).toBe('off'); }
  });
});

describe('saving', () => {
  it('starts private, takes the choice made while creating, and keeps it on later edits', async () => {
    expect((await (await put(cookieOf(B), { address: B, profile: { ...draft, username: 'other' } })).json()).profile.visibility).toEqual(NOTHING_PUBLIC);
    const chosen = { ...NOTHING_PUBLIC, profile: true };
    expect((await (await put(cookieOf(A), { address: A, profile: draft, visibility: chosen })).json()).profile.visibility).toEqual(chosen);
    expect((await (await put(cookieOf(A), { address: A, profile: { ...draft, bio: 'New' } })).json()).profile).toMatchObject({ bio: 'New', visibility: chosen });
  });

  it('checks every field on the server, whatever the browser says', async () => {
    const res = await put(cookieOf(A), { address: A, profile: { ...draft, bio: 'a'.repeat(301), username: 'no spaces', email: 'nope secret' } });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(Object.keys(JSON.parse(text).errors).sort()).toEqual(['bio', 'email', 'username']);
    expect(text).not.toContain('secret');
    expect((await put(cookieOf(A), { address: A, profile: draft, visibility: { profile: 'yes' } })).status).toBe(400);
    expect((await put(cookieOf(A), { address: A })).status).toBe(400);
    expect((await put(cookieOf(A), { address: A, profile: { ...draft, bio: 'a'.repeat(200_000) } })).status).toBe(413);
    expect(s.rows.size).toBe(0);
  });

  it('refuses a username somebody has, in any capitals', async () => {
    await put(cookieOf(B), { address: B, profile: draft });
    const res = await put(cookieOf(A), { address: A, profile: { ...draft, username: 'SYTHE' } });
    expect(res.status).toBe(409);
    expect((await res.json()).errors.username).toMatch(/taken/);
  });

  it('changes the switches, and only of a profile that exists', async () => {
    expect((await patch(cookieOf(A), { address: A, visibility: all })).status).toBe(404);
    await put(cookieOf(A), { address: A, profile: draft });
    expect((await (await patch(cookieOf(A), { address: A, visibility: all })).json()).profile.visibility).toEqual(all);
    expect((await patch(cookieOf(A), { address: A, visibility: { ...all, links: 1 } })).status).toBe(400);
  });
});

describe('profiles from the first Probex contract', () => {
  it('are shown to their owner until there is a stored one, and are never written', async () => {
    s.v1.set(A, { username: 'oldname', bio: 'Old bio', avatarUrl: 'https://i.ibb.co/a/b.png' });
    expect(await (await get(cookieOf(A))).json()).toEqual({ profile: null, old: { username: 'oldname', bio: 'Old bio', avatarUrl: 'https://i.ibb.co/a/b.png' }, canSave: true });
    expect(s.wrote).toEqual([]);
    await put(cookieOf(A), { address: A, profile: draft });
    expect(await (await get(cookieOf(A))).json()).toMatchObject({ profile: { username: 'sythe' }, old: null });
  });

  it('keep their username until their owner has a new profile', async () => {
    s.v1.set(B, { username: 'oldname', bio: '', avatarUrl: '' });
    expect((await put(cookieOf(A), { address: A, profile: { ...draft, username: 'oldname' } })).status).toBe(409);
    expect((await put(cookieOf(B), { address: B, profile: { ...draft, username: 'newname' } })).status).toBe(200);
    expect((await put(cookieOf(A), { address: A, profile: { ...draft, username: 'oldname' } })).status).toBe(200);
  });

  it('do not stand in the way when Arc does not answer', async () => {
    s.v1Down = true;
    expect(await (await get(cookieOf(A))).json()).toEqual({ profile: null, old: null, canSave: true });
    // A new name cannot be checked now, so it is not given away; everything else saves.
    const res = await put(cookieOf(A), { address: A, profile: draft });
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe('try-again');
    expect((await put(cookieOf(A), { address: A, profile: { ...draft, username: '' } })).status).toBe(200);
  });
});

describe('while the table does not exist yet', () => {
  it('stays calm: the owner sees the old profile and that saving is not possible, and nothing leaks', async () => {
    s.v1.set(A, { username: 'oldname', bio: '', avatarUrl: '' });
    s.fail = () => { throw Object.assign(new Error(`relation "profiles" does not exist ${EMAIL}`), { code: '42P01', detail: EMAIL }); };
    const res = await get(cookieOf(A));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ profile: null, old: { username: 'oldname' }, canSave: false });
    const save = await put(cookieOf(A), { address: A, profile: { ...draft, username: '' } });
    expect(save.status).toBe(503);
    const said = (await save.text()) + JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(said).not.toContain('private.person');
    expect(said).not.toContain('relation');
  });
});
