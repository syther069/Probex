import { describe, expect, it } from 'vitest';
import { BIO_MAX, checkProfile, countCharacters, emptyDraft, isAvatarUrl, NOTHING_PUBLIC, readVisibility, type ProfileDraft } from '@/lib/profile-rules';

const draft = (over: Partial<ProfileDraft> = {}): ProfileDraft => ({ ...emptyDraft(), ...over });
const values = (over: Partial<ProfileDraft>) => { const r = checkProfile(draft(over)); if (!r.ok) throw new Error(JSON.stringify(r.errors)); return r.values; };
const errors = (over: Partial<ProfileDraft>) => { const r = checkProfile(draft(over)); return r.ok ? {} : r.errors; };
const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}';

describe('counting characters the way people see them', () => {
  it('counts an emoji family, a flag and an accented letter as one each', () => {
    expect(countCharacters(FAMILY)).toBe(1);
    expect(countCharacters('\u{1F1EE}\u{1F1F3}')).toBe(1);
    expect(countCharacters('e\u0301')).toBe(1);
    expect(countCharacters('hello')).toBe(5);
    expect(countCharacters('')).toBe(0);
  });
});

describe('bio', () => {
  it('takes exactly 300 visible characters, also when they are emoji', () => {
    expect(BIO_MAX).toBe(300);
    expect(values({ bio: 'a'.repeat(300) }).bio).toHaveLength(300);
    expect(countCharacters(values({ bio: FAMILY.repeat(300) }).bio)).toBe(300);
  });
  it('refuses 301', () => {
    expect(errors({ bio: 'a'.repeat(301) }).bio).toMatch(/300/);
    expect(errors({ bio: FAMILY.repeat(301) }).bio).toMatch(/300/);
  });
  it('refuses one letter with thousands of marks piled on it', () => {
    const pile = `a${'\u0301'.repeat(6000)}`;
    expect(countCharacters(pile)).toBe(1);
    expect(errors({ bio: pile }).bio).toBeTruthy();
  });
  it('keeps text as typed, with tidy line breaks and without characters that flip or hide text', () => {
    expect(values({ bio: '  Hi <b>there</b>\r\n\r\n\r\n\r\nBye  ' }).bio).toBe('Hi <b>there</b>\n\nBye');
    expect(values({ bio: 'a\u202Eb\u0000c\u2066d' }).bio).toBe('abcd');
  });
});

describe('username', () => {
  it('is stored in lower case, so no name can be taken twice with other capitals', () => {
    expect(values({ username: ' Sythe_1 ' }).username).toBe('sythe_1');
    expect(values({ username: '@Sythe' }).username).toBe('sythe');
  });
  it('allows only plain letters, numbers and underscores, 3 to 20 of them', () => {
    for (const bad of ['ab', 'a'.repeat(21), 'has space', 'dash-ed', 'syth\u0435', '\uFF53\uFF59\uFF54\uFF48\uFF45', 'a\u200Bbc', '<b>x</b>']) expect(errors({ username: bad }).username, bad).toBeTruthy();
    // The long s and the Kelvin sign turn into plain letters when lowered or uppercased.
    for (const trick of ['\u017Fythe', '\u212Aelvin']) expect(errors({ username: trick }).username, trick).toBeTruthy();
  });
  it('can stay empty', () => { expect(values({ username: ' ' }).username).toBeNull(); });
});

describe('X, Discord and email', () => {
  it('takes an X name with or without the @ or the link', () => {
    for (const typed of ['Probex_1', '@Probex_1', 'https://x.com/Probex_1', 'x.com/Probex_1/', 'https://www.twitter.com/Probex_1?s=20']) expect(values({ xHandle: typed }).xHandle, typed).toBe('Probex_1');
    for (const bad of ['has space', 'a'.repeat(16), 'https://evil.example/x', 'x.com/a/b', 'javascript:alert(1)']) expect(errors({ xHandle: bad }).xHandle, bad).toBeTruthy();
  });
  it('takes a Discord username', () => {
    expect(values({ discordName: '@Probex.User_1' }).discordName).toBe('probex.user_1');
    for (const bad of ['a', 'two..dots', 'Name#1234', 'a'.repeat(33), 'has space']) expect(errors({ discordName: bad }).discordName, bad).toBeTruthy();
  });
  it('takes a normal email address', () => {
    expect(values({ email: ' someone+probex@gmail.com ' }).email).toBe('someone+probex@gmail.com');
    for (const bad of ['gmail.com', 'a@b', 'a b@gmail.com', 'a@@gmail.com', 'a@gmail..com', `${'a'.repeat(65)}@gmail.com`, `a@${'b'.repeat(250)}.com`, 'a@gmail.com\nbcc:x@y.zz']) expect(errors({ email: bad }).email, bad).toBeTruthy();
  });
  it('can all stay empty', () => {
    expect(values({})).toEqual({ username: null, bio: '', avatarUrl: null, xHandle: null, discordName: null, email: null });
  });
  it('never repeats what was typed in an error', () => {
    expect(JSON.stringify(errors({ email: 'secret person@gmail' }))).not.toContain('secret');
  });
});

describe('photo address', () => {
  it('is only ever the image host the upload uses', () => {
    expect(isAvatarUrl('https://i.ibb.co/abc123/me.png')).toBe(true);
    for (const bad of ['http://i.ibb.co/a/b.png', 'https://i.ibb.co.evil.example/a.png', 'https://evil.example/i.ibb.co/a.png', 'https://u@i.ibb.co/a.png', 'javascript:alert(1)', 'data:image/png;base64,aa', `https://i.ibb.co/${'a'.repeat(600)}`, 'https://i.ibb.co/a.png" onerror="x']) expect(isAvatarUrl(bad), bad).toBe(false);
    expect(errors({ avatarUrl: 'https://evil.example/a.png' }).avatarUrl).toBeTruthy();
  });
});

describe('input that is not a profile', () => {
  it('is refused, never guessed', () => {
    for (const bad of [null, 'x', 5, [], { username: 5 }, { ...emptyDraft(), email: { a: 1 } }]) expect(checkProfile(bad).ok).toBe(false);
  });
});

describe('what is public', () => {
  it('is nothing until it is chosen', () => {
    expect(NOTHING_PUBLIC).toEqual({ profile: false, positions: false, history: false, links: false });
  });
  it('takes only four real yes or no answers', () => {
    expect(readVisibility({ profile: true, positions: false, history: true, links: false })).toEqual({ profile: true, positions: false, history: true, links: false });
    for (const bad of [null, {}, { profile: true }, { profile: 'true', positions: false, history: false, links: false }, { profile: 1, positions: 0, history: 0, links: 0 }]) expect(readVisibility(bad)).toBeNull();
    // An unknown switch, such as one for the email, does not exist.
    expect(readVisibility({ profile: true, positions: true, history: true, links: true, email: true })).toEqual({ profile: true, positions: true, history: true, links: true });
  });
});
