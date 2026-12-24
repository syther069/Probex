-- Owner console actions (mainnet plan 6.7, PR 9). Apply to each network database after 018:
--   node scripts/apply-migration.mjs db/migrations/019_admin_actions.sql --network testnet
--   node scripts/apply-migration.mjs db/migrations/019_admin_actions.sql --network mainnet
-- One row per action the owner confirmed with a passkey. Mainnet publishes and proposals wait 10 minutes (run_after)
-- and can be cancelled until then. A row runs at most once: scheduled -> running -> done, failed or unknown.
create table if not exists admin_actions (
  id uuid primary key,
  chain_id integer not null,
  kind text not null,
  payload jsonb not null,
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  -- What the action is about (one market, one draft). Null when repeats are harmless, as for a pause.
  target text,
  actor text not null,
  status text not null default 'scheduled' check (status in ('scheduled', 'running', 'done', 'failed', 'unknown', 'cancelled')),
  created_at timestamptz not null default now(),
  run_after timestamptz not null,
  started_at timestamptz,
  finished_at timestamptz,
  tx_hash text check (tx_hash is null or tx_hash ~ '^0x[0-9a-fA-F]{64}$'),
  message text
);
-- statement
-- One live action per target: two proposals for one market can never both wait or run.
create unique index if not exists admin_actions_live_target_uniq on admin_actions (chain_id, target)
  where target is not null and status in ('scheduled', 'running');
-- statement
create index if not exists admin_actions_due_idx on admin_actions (chain_id, run_after) where status = 'scheduled';
-- statement
create index if not exists admin_actions_recent_idx on admin_actions (chain_id, created_at desc);
