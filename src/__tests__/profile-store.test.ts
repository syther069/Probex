import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ calls: [] as { text: string; values: unknown[] }[], answer: (() => []) as (text: string) => unknown, missing: false }));
vi.mock('@/lib/accounts-db', () => ({
  getAccountsSql: () => {
    if (db.missing) throw new Error('Accounts database is not configured. Set DATABASE_URL_ACCOUNTS.');
    return (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?').replace(/\s+/g, ' ').trim();
      db.calls.push({ text, values });
      return Promise.resolve().then(() => db.answer(text));
    };
  },
}));

import { readOwnProfile, readPublicFields, ProfileStoreError, saveProfile, saveVisibility } from '@/lib/profile-store';

const A = '0xAbCdEf1111111111111111111111111111111111';
const low = A.toLowerCase();
const EMAIL = 'private.person@gmail.com';
const row = {
  address: low, username: 'sythe', bio: 'Hi', avatar_url: 'https://i.ibb.co/a/b.png', x_handle: 'probex', discord_name: 'sythe.1', email: EMAIL,
  public_profile: true, public_positions: false, public_history: true, public_links: false,
};
const values = { username: 'sythe', bio: 'Hi', avatarUrl: null, xHandle: null, discordName: null, email: EMAIL };
const visibility = { profile: true, positions: false, history: true, links: false };
const pgError = (code: string, constraint?: string) => Object.assign(new Error('db'), { code, constraint, detail: `Failing row contains (${EMAIL})` });
const problemOf = (p: Promise<unknown>) => p.then(() => 'none', (e: unknown) => (e instanceof ProfileStoreError ? e.problem : 'other'));

beforeEach(() => { db.calls = []; db.answer = () => [row]; db.missing = false; vi.spyOn(console, 'error').mockImplementation(() => undefined); });

describe('reading a profile', () => {
  it('gives the owner everything, looked up by lower case address', async () => {
    expect(await readOwnProfile(A)).toEqual({
      username: 'sythe', bio: 'Hi', avatarUrl: 'https://i.ibb.co/a/b.png', xHandle: 'probex', discordName: 'sythe.1', email: EMAIL, visibility,
    });
    expect(db.calls[0].values).toEqual([low]);
  });

  it('never even reads the email for a public page', async () => {
    const fields = await readPublicFields(A);
    expect(db.calls[0].text).not.toMatch(/email|\*/);
    expect(JSON.stringify(fields)).not.toContain(EMAIL);
    expect(fields).not.toHaveProperty('email');
  });

  it('is null when there is no profile', async () => {
    db.answer = () => [];
    expect(await readOwnProfile(A)).toBeNull();
    expect(await readPublicFields(A)).toBeNull();
  });
});

describe('when profiles cannot be stored yet', () => {
  it('says so in one way for a missing table, a missing setting and a database that is down', async () => {
    db.answer = () => { throw pgError('42P01'); };
    expect(await problemOf(readOwnProfile(A))).toBe('unavailable');
    expect(await problemOf(saveProfile(A, values, visibility))).toBe('unavailable');
    db.answer = () => { throw new Error('fetch failed'); };
    expect(await problemOf(readPublicFields(A))).toBe('unavailable');
    db.missing = true;
    expect(await problemOf(readOwnProfile(A))).toBe('unavailable');
    expect(await problemOf(saveVisibility(A, visibility))).toBe('unavailable');
  });

  it('logs a code, never the row, because a database error can quote the email', async () => {
    db.answer = () => { throw pgError('23514', 'profiles_email_check'); };
    const error = await saveProfile(A, values, visibility).catch((e: unknown) => e);
    const said = JSON.stringify(vi.mocked(console.error).mock.calls) + String(error) + JSON.stringify(error, Object.getOwnPropertyNames(error as object)) + String((error as Error).cause);
    expect(said).toContain('23514');
    expect(said).not.toContain('private.person');
  });
});

describe('saving', () => {
  it('writes the row of this address only, in one statement', async () => {
    await saveProfile(A, values, visibility);
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0].text).toMatch(/^insert into profiles .* on conflict \(address\) do update set /);
    expect(db.calls[0].values[0]).toBe(low);
  });

  it('keeps the public switches of an existing profile when none are given', async () => {
    await saveProfile(A, values, null);
    const { text, values: sent } = db.calls[0];
    expect(sent.some((v) => typeof v === 'boolean')).toBe(false);
    // Not given: a new row starts private, an existing one keeps what it had.
    for (const column of ['public_profile', 'public_positions', 'public_history', 'public_links']) expect(text).toContain(`${column} = coalesce(?::boolean, profiles.${column})`);
    expect(text.split('on conflict')[0].match(/coalesce\(\?::boolean, false\)/g)).toHaveLength(4);
  });

  it('says when the username belongs to somebody else', async () => {
    db.answer = () => { throw pgError('23505', 'profiles_username_key'); };
    expect(await problemOf(saveProfile(A, values, visibility))).toBe('username-taken');
  });

  it('changes the switches of an existing profile, and is null without one', async () => {
    expect(await saveVisibility(A, visibility)).toMatchObject({ visibility });
    expect(db.calls[0].text).toMatch(/^update profiles set .* where address = \?/);
    expect(db.calls[0].values.at(-1)).toBe(low);
    db.answer = () => [];
    expect(await saveVisibility(A, visibility)).toBeNull();
  });

});
