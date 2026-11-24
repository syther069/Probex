-- Phase 4: V2.1 market fields (trading cutoff, early close) and the second price source for crypto settlement.
-- All additive. The app works without this migration: V2.1 indexing and the cross-check stay off until it is applied.
alter table markets_v2 add column if not exists trading_cutoff bigint
-- statement
alter table markets_v2 add column if not exists closed_early_at bigint
-- statement
-- Second price at a crypto market's close (Pyth, else Chainlink on Arc). One row per market and provider.
create table if not exists close_cross_checks (
  market_id text not null,
  provider text not null check (provider in ('pyth', 'chainlink')),
  symbol text not null,
  price double precision not null check (price > 0),
  observed_at bigint not null,
  close_time bigint not null,
  created_at timestamptz not null default now(),
  primary key (market_id, provider)
)
