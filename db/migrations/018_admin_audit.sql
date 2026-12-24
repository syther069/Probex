-- Admin console action log (mainnet plan 6.7, PR 7). Apply to each network database:
--   node scripts/apply-migration.mjs db/migrations/018_admin_audit.sql --network testnet
--   node scripts/apply-migration.mjs db/migrations/018_admin_audit.sql --network mainnet
-- Append-only: who, what, payload hash, transaction hash and time. Updates and deletes are refused by a trigger.
create table if not exists admin_audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor text not null,
  action text not null,
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  payload jsonb not null,
  tx_hash text check (tx_hash is null or tx_hash ~ '^0x[0-9a-fA-F]{64}$')
);
-- statement
create index if not exists admin_audit_at_idx on admin_audit (at desc);
-- statement
create or replace function admin_audit_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'admin_audit is append-only';
end;
$$;
-- statement
drop trigger if exists admin_audit_no_change on admin_audit;
-- statement
create trigger admin_audit_no_change before update or delete on admin_audit
  for each row execute function admin_audit_append_only();
