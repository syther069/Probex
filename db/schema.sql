create table if not exists sync_state (
  id text primary key,
  last_block numeric(78, 0) not null default 0,
  lease_token text,
  lease_expires_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists indexed_events (
  transaction_hash text not null,
  log_index integer not null,
  event_name text not null,
  block_number numeric(78, 0) not null,
  created_at timestamptz not null default now(),
  primary key (transaction_hash, log_index)
);

create table if not exists markets_index (
  market_id text primary key,
  category text not null,
  question text not null,
  analysis_json jsonb,
  resolution_time numeric(78, 0) not null,
  follow_pool numeric(78, 0) not null default 0,
  fade_pool numeric(78, 0) not null default 0,
  resolved boolean not null default false,
  outcome smallint not null default 0,
  status text not null default 'OPEN',
  created_block numeric(78, 0),
  updated_block numeric(78, 0),
  updated_at timestamptz not null default now()
);

create index if not exists markets_index_active_idx
  on markets_index (resolved, resolution_time desc);

create table if not exists positions_index (
  market_id text not null references markets_index(market_id) on delete cascade,
  wallet_address text not null,
  side smallint not null check (side in (0, 1)),
  amount numeric(78, 0) not null default 0,
  first_staked_block numeric(78, 0),
  last_staked_block numeric(78, 0),
  primary key (market_id, wallet_address, side)
);

create index if not exists positions_index_wallet_idx
  on positions_index (lower(wallet_address));

create index if not exists positions_index_market_wallet_idx
  on positions_index (market_id, lower(wallet_address));

create index if not exists markets_index_resolution_outcome_idx
  on markets_index (resolved, outcome);

create table if not exists claims_index (
  market_id text not null,
  wallet_address text not null,
  amount numeric(78, 0) not null default 0,
  claimed_block numeric(78, 0),
  primary key (market_id, wallet_address)
);

create table if not exists oracle_attempts (
  id bigserial primary key,
  market_id text not null references markets_index(market_id) on delete cascade,
  attempted_at timestamptz not null default now(),
  outcome smallint,
  status text not null,
  transaction_hash text,
  error_message text,
  provider text,
  observed_value text,
  observed_at timestamptz,
  decision_reason text,
  question_result text,
  prediction text
);

create table if not exists profile_uploads (
  signature text primary key,
  wallet_address text not null,
  created_at timestamptz not null default now()
);

create index if not exists profile_uploads_wallet_created_idx
  on profile_uploads (lower(wallet_address), created_at desc);

alter table markets_index add column if not exists status text not null default 'OPEN';
alter table sync_state add column if not exists lease_token text;
alter table sync_state add column if not exists lease_expires_at timestamptz;
alter table oracle_attempts add column if not exists provider text;
alter table oracle_attempts add column if not exists observed_value text;
alter table oracle_attempts add column if not exists observed_at timestamptz;
alter table oracle_attempts add column if not exists decision_reason text;
alter table oracle_attempts add column if not exists question_result text;
alter table oracle_attempts add column if not exists prediction text;

create index if not exists sync_state_lease_expiry_idx
  on sync_state (lease_expires_at);
create index if not exists indexed_events_block_number_idx
  on indexed_events (block_number);
create index if not exists indexed_events_event_block_idx
  on indexed_events (event_name, block_number desc);
create index if not exists claims_index_wallet_idx
  on claims_index (lower(wallet_address));

-- Migration 010: chain scope for the V1 market index (NOT NULL follows in 011, after the backfill).
alter table markets_index add column if not exists chain_id numeric(78, 0);
create index if not exists markets_index_chain_idx
  on markets_index (chain_id, resolved, resolution_time desc);
-- Migration 011 (after the backfill): chain_id required.
alter table markets_index alter column chain_id set not null;
