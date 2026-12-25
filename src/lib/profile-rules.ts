/**
 * What a profile may contain. The form and the server use the same rules, and the server always decides. Everything is plain
 * text: nothing here is ever treated as HTML or as a link to follow.
 */
export type ProfileDraft = { username: string; bio: string; avatarUrl: string; xHandle: string; discordName: string; email: string };
export type ProfileValues = {
  username: string | null; bio: string; avatarUrl: string | null; xHandle: string | null; discordName: string | null; email: string | null;
};
/** What the owner shows on the public page. There is no switch for the email, because it is never public. */
export type Visibility = { profile: boolean; positions: boolean; history: boolean; links: boolean };
/** Everything about a profile. Only its owner ever gets this. */
export type OwnProfile = ProfileValues & { visibility: Visibility };

export type ProfileErrors = Partial<Record<keyof ProfileDraft, string>>;

export const BIO_MAX = 300;
/** Visible characters can be long (a family emoji is up to 11 code points); this stops one letter with a pile of marks. */
const BIO_CODE_POINTS_MAX = 4000;

export const NOTHING_PUBLIC: Visibility = { profile: false, positions: false, history: false, links: false };
export const emptyDraft = (): ProfileDraft => ({ username: '', bio: '', avatarUrl: '', xHandle: '', discordName: '', email: '' });
export const draftOf = (p: Partial<ProfileValues>): ProfileDraft => ({
  username: p.username ?? '', bio: p.bio ?? '', avatarUrl: p.avatarUrl ?? '', xHandle: p.xHandle ?? '', discordName: p.discordName ?? '', email: p.email ?? '',
});

const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;
/** Characters as a person counts them: an emoji, a flag or an accented letter is one. */
export function countCharacters(text: string): number {
  if (!segmenter) return [...text].length;
  let count = 0;
  for (const part of segmenter.segment(text)) if (part) count += 1;
  return count;
}

/** Control characters, and the ones that turn the direction of the text around them. */
const HIDDEN = /[\p{Cc}\u202A-\u202E\u2066-\u2069\uFEFF]/gu;
/** The bio as it is stored and counted: same words, tidy line breaks, nothing hidden. */
export const cleanBio = (text: string): string => text.normalize('NFC').replace(/\r\n?/g, '\n')
  .replace(HIDDEN, (c) => (c === '\n' ? c : c === '\t' ? ' ' : '')).replace(/\n{3,}/g, '\n\n').trim();

const AVATAR = /^https:\/\/i\.ibb\.co\/[A-Za-z0-9/_.%-]+$/;
/** The image host of the photo upload, the only one the site's security policy lets a page load. */
export const isAvatarUrl = (url: string): boolean => url.length <= 512 && AVATAR.test(url);

const X_LINK = /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/@?([^/?#]+)\/?(?:[?#].*)?$/i;
const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;

export function checkProfile(input: unknown): { ok: true; values: ProfileValues } | { ok: false; errors: ProfileErrors } {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const fields = Object.keys(emptyDraft()) as (keyof ProfileDraft)[];
  if (fields.some((field) => typeof raw[field] !== 'string')) return { ok: false, errors: {} };
  const text = (field: keyof ProfileDraft) => (raw[field] as string).trim();
  const errors: ProfileErrors = {};

  const username = text('username').replace(/^@/, '');
  // Checked before it is lowered: a few foreign letters turn into plain ones when their case changes.
  if (username && !/^[A-Za-z0-9_]{3,20}$/.test(username)) errors.username = 'Use 3 to 20 letters, numbers or underscores.';

  const bio = cleanBio(raw.bio as string);
  if (countCharacters(bio) > BIO_MAX) errors.bio = `Your bio can have up to ${BIO_MAX} characters.`;
  else if ([...bio].length > BIO_CODE_POINTS_MAX) errors.bio = 'Your bio has too many combined characters.';

  const avatarUrl = text('avatarUrl');
  if (avatarUrl && !isAvatarUrl(avatarUrl)) errors.avatarUrl = 'Upload the photo again.';

  const xHandle = (X_LINK.exec(text('xHandle'))?.[1] ?? text('xHandle')).replace(/^@/, '');
  if (xHandle && !/^[A-Za-z0-9_]{1,15}$/.test(xHandle)) errors.xHandle = 'Use your X name, such as @name: up to 15 letters, numbers or underscores.';

  const discordName = text('discordName').replace(/^@/, '').toLowerCase();
  if (discordName && (!/^[a-z0-9_.]{2,32}$/.test(discordName) || discordName.includes('..'))) {
    errors.discordName = 'Use your Discord username: 2 to 32 letters, numbers, dots or underscores.';
  }

  const email = text('email');
  if (email && (email.length > 254 || !EMAIL.test(email))) errors.email = 'Enter an email address such as name@gmail.com.';

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    values: {
      username: username.toLowerCase() || null, bio, avatarUrl: avatarUrl || null, xHandle: xHandle || null, discordName: discordName || null, email: email || null,
    },
  };
}

/** The four switches, or null when any of them is not a plain yes or no. */
export function readVisibility(input: unknown): Visibility | null {
  const { profile, positions, history, links } = (input ?? {}) as Record<string, unknown>;
  if (typeof profile !== 'boolean' || typeof positions !== 'boolean' || typeof history !== 'boolean' || typeof links !== 'boolean') return null;
  return { profile, positions, history, links };
}
