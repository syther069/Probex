-- Admin console sign-in state (mainnet plan 6.7, PR 7). Accounts database only:
--   node scripts/apply-migration.mjs db/migrations/accounts/001_admin_console.sql --accounts
-- One copy for both networks, so the owner's passkeys and sessions work on testnet and mainnet.
-- Only public keys are stored. Session tokens and client addresses are stored as SHA-256 hashes.
create table if not exists admin_passkeys (
  id text primary key,
  public_key text not null,
  counter bigint not null default 0 check (counter >= 0),
  transports text[] not null default '{}',
  label text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
-- statement
create table if not exists admin_challenges (
  challenge text primary key,
  purpose text not null check (purpose in ('register', 'login', 'action')),
  session_hash text,
  action_digest text,
  expires_at timestamptz not null,
  check ((purpose = 'action') = (session_hash is not null and action_digest is not null))
);
-- statement
create index if not exists admin_challenges_expires_idx on admin_challenges (expires_at);
-- statement
create table if not exists admin_sessions (
  token_hash text primary key,
  passkey_id text not null references admin_passkeys (id) on delete cascade,
  created_at timestamptz not null,
  last_seen_at timestamptz not null,
  expires_at timestamptz not null,
  check (expires_at > created_at)
);
-- statement
create table if not exists admin_auth_events (
  id bigserial primary key,
  at timestamptz not null default now(),
  kind text not null check (kind in ('register_ok', 'register_failed', 'login_ok', 'login_failed', 'setup_code_failed',
    'action_confirmed', 'action_failed', 'logout', 'logout_all')),
  ip_hash text not null,
  passkey_id text,
  detail text
);
-- statement
create index if not exists admin_auth_events_ip_at_idx on admin_auth_events (ip_hash, at);
