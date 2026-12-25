-- User profiles. Accounts database only, one copy for both networks:
--   node scripts/apply-migration.mjs db/migrations/accounts/002_profiles.sql --accounts
-- The server checks every field first (src/lib/profile-rules.ts); the checks here are the second line.
-- Everything is private until its owner switches it on. The email has no switch: it is never public.
create table if not exists profiles (
  address text primary key check (address ~ '^0x[0-9a-f]{40}$'),
  username text check (username ~ '^[a-z0-9_]{3,20}$'),
  -- People see at most 300 characters; one of them, such as a family emoji, can be many code points.
  bio text not null default '' check (char_length(bio) <= 4000),
  avatar_url text check (avatar_url like 'https://i.ibb.co/%' and char_length(avatar_url) <= 512),
  x_handle text check (x_handle ~ '^[A-Za-z0-9_]{1,15}$'),
  discord_name text check (discord_name ~ '^[a-z0-9_.]{2,32}$'),
  email text check (char_length(email) between 3 and 254),
  public_profile boolean not null default false,
  public_positions boolean not null default false,
  public_history boolean not null default false,
  public_links boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- statement
create unique index if not exists profiles_username_key on profiles (lower(username));
