-- X Intents (docs/superpowers/specs/2026-12-05-x-intents-design.md, section 5): Grok drafts YES/NO markets from X,
-- the operator approves or rejects them at /ops/intents, approved ones are published on Arc testnet.
-- One row per intent per network (chain_id). Additive only: a new table and its indexes.
-- deadline is stored as text YYYY-MM-DD (UTC) so it round-trips without a time zone shift.
create table if not exists x_intents (
  id text primary key,
  chain_id bigint not null,
  status text not null default 'draft' check (status in ('draft', 'approved', 'rejected', 'published', 'failed', 'expired')),
  grp text not null check (grp in ('markets', 'world', 'trending')),
  kind text not null check (kind in ('price', 'event', 'word_watch')),
  category text not null check (category in ('CRYPTO', 'SPORTS', 'POLITICS', 'TECHNOLOGY', 'ECONOMICS', 'CULTURE')),
  ladder_id text,
  ladder_step integer,
  topic text not null,
  question text not null,
  rule text not null,
  if_unclear text not null,
  deadline text not null check (deadline ~ '^\d{4}-\d{2}-\d{2}$'),
  deadline_time timestamptz,
  source_name text not null,
  source_url text not null,
  symbol text,
  threshold double precision,
  watch_word text,
  heat double precision not null,
  heat_flags jsonb not null default '[]'::jsonb,
  peak_heat double precision not null,
  x_lean double precision not null check (x_lean >= 0 and x_lean <= 1),
  approx_posts integer not null check (approx_posts >= 0),
  venue jsonb,
  counter_case text,
  citations jsonb not null default '[]'::jsonb,
  model text not null,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  published_market_id text,
  error text
)
-- statement
create index if not exists x_intents_queue_idx
  on x_intents (chain_id, status, created_at desc)
-- statement
create index if not exists x_intents_ladder_idx
  on x_intents (chain_id, ladder_id)
-- statement
-- The same question cannot be live twice on one network; rejected, failed and expired rows do not block a redraft.
create unique index if not exists x_intents_live_question_uniq
  on x_intents (chain_id, lower(question)) where status in ('draft', 'approved', 'published')
-- statement
-- One row per x-intents job run per network (T5). started_at guards the run interval, grok_calls the daily call cap,
-- and the row keeps what the run drafted, rejected and failed on.
create table if not exists x_intents_runs (
  id text primary key,
  chain_id bigint not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  grok_calls integer not null default 0 check (grok_calls >= 0),
  drafted integer not null default 0 check (drafted >= 0),
  rejected jsonb not null default '[]'::jsonb,
  errors jsonb not null default '[]'::jsonb
)
-- statement
create index if not exists x_intents_runs_chain_started_idx
  on x_intents_runs (chain_id, started_at desc)
