-- Phase 3: operator-approved promotion of external venue markets (rebuild plan).
-- promotion_candidates: the queue. The promotion-queue cron adds candidates with a quality report and the
-- cross-venue odds gap; the operator approves or rejects each in /ops/promotions; promote-live-markets publishes
-- approved rows only. external_market_settlements already exists in the live database but was only defined in
-- TypeScript (externalSettlement.ts); it is recorded here unchanged ("if not exists", so a no-op on the live DB).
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
)
-- statement
create index if not exists promotion_candidates_queue_idx
  on promotion_candidates (chain_id, status, odds_gap_points desc nulls last, volume desc nulls last)
-- statement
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
  )
-- statement
create index if not exists external_market_settlements_status_idx
    on external_market_settlements (chain_id, status, last_checked_at)
-- statement
create index if not exists external_market_settlements_arc_market_idx
    on external_market_settlements (chain_id, lower(arc_market_id))
