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
-- Migration 012: operator promotion queue, and external_market_settlements recorded from TypeScript.
create table if not exists promotion_candidates (
  id text primary key,
  chain_id numeric(78, 0) not null,
  live_market_id text not null,
  source text not null check (source in ('polymarket', 'kalshi', 'manifold')),
  external_market_id text,
  category text not null,
  question text not null,
  source_url text not null,
  close_time timestamptz,
  resolution_source text,
  venue_price numeric check (venue_price is null or (venue_price >= 0 and venue_price <= 1)),
  volume numeric,
  liquidity numeric,
  quality jsonb not null default '{}'::jsonb,
  other_venues jsonb not null default '[]'::jsonb,
  odds_gap_points numeric,
  match_confirmed boolean not null default false,
  status text not null default 'queued' check (status in ('queued', 'approved', 'publishing', 'rejected', 'published', 'failed', 'expired')),
  decided_at timestamptz,
  published_market_id text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (chain_id, live_market_id)
);
create index if not exists promotion_candidates_queue_idx
  on promotion_candidates (chain_id, status, odds_gap_points desc nulls last, volume desc nulls last);
create table if not exists external_market_settlements (
    chain_id numeric(78, 0) not null,
    live_market_id text not null,
    source text not null,
    external_market_id text not null,
    category text not null,
    question text not null,
    source_url text not null,
    resolution_source text,
    source_probability numeric,
    signal_edge numeric,
    arc_market_id text not null check (arc_market_id ~ '^0x[a-fA-F0-9]{64}$'),
    arc_market_address text check (arc_market_address is null or arc_market_address ~ '^0x[a-fA-F0-9]{40}$'),
    amm_address text check (amm_address is null or amm_address ~ '^0x[a-fA-F0-9]{40}$'),
    create_tx_hash text check (create_tx_hash is null or create_tx_hash ~ '^0x[a-fA-F0-9]{64}$'),
    status text not null check (status in ('SELECTED', 'PROMOTED', 'OPEN', 'CLOSED', 'SOURCE_PENDING', 'SOURCE_RESOLVED', 'SOURCE_AMBIGUOUS', 'RESOLVED', 'VOIDED', 'FAILED')),
    source_outcome text check (source_outcome in ('YES', 'NO', 'UNDETERMINED')),
    source_outcome_observed_at timestamptz,
    source_outcome_evidence jsonb,
    last_checked_at timestamptz,
    resolution_tx_hash text check (resolution_tx_hash is null or resolution_tx_hash ~ '^0x[a-fA-F0-9]{64}$'),
    void_tx_hash text check (void_tx_hash is null or void_tx_hash ~ '^0x[a-fA-F0-9]{64}$'),
    error_message text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    primary key (chain_id, live_market_id),
    unique (chain_id, arc_market_id)
  );
create index if not exists external_market_settlements_status_idx
    on external_market_settlements (chain_id, status, last_checked_at);
create index if not exists external_market_settlements_arc_market_idx
    on external_market_settlements (chain_id, lower(arc_market_id));
-- Migration 013: V2.1 market fields and the settlement cross-check. In an empty database markets_v2 comes with migration 003, and 013 adds them.
alter table if exists markets_v2 add column if not exists trading_cutoff bigint;
alter table if exists markets_v2 add column if not exists closed_early_at bigint;
create table if not exists close_cross_checks (
  market_id text not null,
  provider text not null check (provider in ('pyth', 'chainlink')),
  symbol text not null,
  price double precision not null check (price > 0),
  observed_at bigint not null,
  close_time bigint not null,
  created_at timestamptz not null default now(),
  primary key (market_id, provider)
);
