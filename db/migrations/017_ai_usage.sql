-- AI usage ledger (X Intents V2 Stage B, plan phase 15). New table only; nothing existing changes.
-- One row per HTTP attempt to a provider ('attempt') and one per budget hold taken before a paid call ('reservation').
-- Money counted = every attempt's cost_usd + every reservation still 'reserved' or 'unreconciled'.
-- cost_source: billed (the provider's own figure), estimated (published rates or the reserved estimate),
-- none (refused before any work, free), unknown (server error; counted as 0 but not known to be free).
create table if not exists ai_usage (
  id text primary key,
  kind text not null check (kind in ('attempt', 'reservation')),
  provider text not null,
  feature text not null,
  priority smallint not null,
  chain_id bigint,
  run_id text,
  reservation_id text,
  status text not null check (status in ('reserved', 'released', 'settled', 'failed', 'unreconciled')),
  reserved_usd double precision not null default 0 check (reserved_usd >= 0),
  cost_usd double precision not null default 0 check (cost_usd >= 0),
  cost_source text not null check (cost_source in ('billed', 'estimated', 'none', 'unknown')),
  model text,
  key_slot text check (key_slot in ('main', 'backup')),
  outcome text check (outcome in ('ok', 'http_error', 'network_error', 'aborted')),
  http_status integer,
  input_tokens bigint,
  output_tokens bigint,
  cached_tokens bigint,
  reasoning_tokens bigint,
  x_posts integer,
  x_profiles integer,
  web_searches integer,
  usage jsonb,
  response_id text,
  duration_ms integer,
  error text,
  created_at timestamptz not null default now()
)
-- statement
-- A provider response is counted once, even if a report is delivered twice.
create unique index if not exists ai_usage_response_uniq on ai_usage (response_id) where response_id is not null
-- statement
create index if not exists ai_usage_created_idx on ai_usage (created_at desc)
-- statement
create index if not exists ai_usage_feature_idx on ai_usage (feature, created_at desc)
-- statement
create index if not exists ai_usage_open_holds_idx on ai_usage (created_at) where kind = 'reservation' and status = 'reserved'
