/**
 * Profiles in the accounts database (db/migrations/accounts/002_profiles.sql). Server only. The caller checks who is asking;
 * this file only ever touches the row of the address it is given.
 */
import { getAccountsSql } from './accounts-db';
import type { OwnProfile, ProfileValues, Visibility } from './profile-rules';

export class ProfileStoreError extends Error {
  /** `unavailable`: no table yet, no database configured, or the database did not answer. */
  constructor(readonly problem: 'unavailable' | 'username-taken') {
    super(problem === 'unavailable' ? 'Profiles cannot be read or saved right now' : 'This username is taken');
    this.name = 'ProfileStoreError';
  }
}

type Row = Record<string, unknown>;

async function run(query: (sql: ReturnType<typeof getAccountsSql>) => PromiseLike<unknown>): Promise<Row | null> {
  try {
    return ((await query(getAccountsSql())) as Row[])[0] ?? null;
  } catch (error) {
    const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
    if (code === '23505' && constraint === 'profiles_username_key') throw new ProfileStoreError('username-taken');
    // Only the code: a database error can quote the whole row, email included. A missing table is expected before the migration.
    if (code !== '42P01') console.error('Profile storage failed:', typeof code === 'string' ? code : 'no answer');
    throw new ProfileStoreError('unavailable');
  }
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
/** What a public page may be made from. It has no email: the query does not ask for it. */
export type PublicFields = Omit<OwnProfile, 'email'>;
const publicFieldsOf = (row: Row): PublicFields => ({
  username: text(row.username), bio: text(row.bio) ?? '', avatarUrl: text(row.avatar_url), xHandle: text(row.x_handle), discordName: text(row.discord_name),
  visibility: { profile: row.public_profile === true, positions: row.public_positions === true, history: row.public_history === true, links: row.public_links === true },
});
const ownProfileOf = (row: Row): OwnProfile => ({ ...publicFieldsOf(row), email: text(row.email) });

/** Everything, for the owner only. */
export async function readOwnProfile(address: string): Promise<OwnProfile | null> {
  const row = await run((sql) => sql`
    select username, bio, avatar_url, x_handle, discord_name, email, public_profile, public_positions, public_history, public_links
    from profiles where address = ${address.toLowerCase()}`);
  return row && ownProfileOf(row);
}

export async function readPublicFields(address: string): Promise<PublicFields | null> {
  const row = await run((sql) => sql`
    select username, bio, avatar_url, x_handle, discord_name, public_profile, public_positions, public_history, public_links
    from profiles where address = ${address.toLowerCase()}`);
  return row && publicFieldsOf(row);
}

/** For the owner's console only: every field and when the account was made, the newest first. */
export type ConsoleProfile = OwnProfile & { address: string; createdAt: string; updatedAt: string };
export async function listProfiles(most = 500): Promise<ConsoleProfile[]> {
  try {
    const rows = await getAccountsSql()`
      select address, username, bio, avatar_url, x_handle, discord_name, email, public_profile, public_positions, public_history, public_links, created_at, updated_at
      from profiles order by created_at desc limit ${most}` as Row[];
    return rows.map((row) => ({ ...ownProfileOf(row), address: String(row.address), createdAt: new Date(row.created_at as string).toISOString(), updatedAt: new Date(row.updated_at as string).toISOString() }));
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    // Only the code, as above.
    throw new Error(typeof code === 'string' ? `error ${code}` : 'no answer');
  }
}

/** Creates or replaces the profile. Without `visibility` a new profile is private and an existing one keeps its switches. */
export async function saveProfile(address: string, v: ProfileValues, visibility: Visibility | null): Promise<OwnProfile> {
  const show = visibility ?? { profile: null, positions: null, history: null, links: null };
  const row = await run((sql) => sql`
    insert into profiles (address, username, bio, avatar_url, x_handle, discord_name, email, public_profile, public_positions, public_history, public_links)
    values (${address.toLowerCase()}, ${v.username}, ${v.bio}, ${v.avatarUrl}, ${v.xHandle}, ${v.discordName}, ${v.email},
      coalesce(${show.profile}::boolean, false), coalesce(${show.positions}::boolean, false),
      coalesce(${show.history}::boolean, false), coalesce(${show.links}::boolean, false))
    on conflict (address) do update set
      username = excluded.username, bio = excluded.bio, avatar_url = excluded.avatar_url, x_handle = excluded.x_handle,
      discord_name = excluded.discord_name, email = excluded.email,
      public_profile = coalesce(${show.profile}::boolean, profiles.public_profile),
      public_positions = coalesce(${show.positions}::boolean, profiles.public_positions),
      public_history = coalesce(${show.history}::boolean, profiles.public_history),
      public_links = coalesce(${show.links}::boolean, profiles.public_links),
      updated_at = now()
    returning username, bio, avatar_url, x_handle, discord_name, email, public_profile, public_positions, public_history, public_links`);
  if (!row) throw new ProfileStoreError('unavailable');
  return ownProfileOf(row);
}

/** Changes what is public. Null when this address has no profile yet. */
export async function saveVisibility(address: string, v: Visibility): Promise<OwnProfile | null> {
  const row = await run((sql) => sql`
    update profiles set public_profile = ${v.profile}, public_positions = ${v.positions}, public_history = ${v.history}, public_links = ${v.links}, updated_at = now()
    where address = ${address.toLowerCase()}
    returning username, bio, avatar_url, x_handle, discord_name, email, public_profile, public_positions, public_history, public_links`);
  return row && ownProfileOf(row);
}
