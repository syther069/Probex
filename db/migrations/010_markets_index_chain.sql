-- Rebuild plan Phase 1 task 2: chain scope for the V1 market index.
-- Additive only. chain_id stays nullable until scripts/backfill-market-chains.mts has tagged every row;
-- migration 011 then makes it NOT NULL. Apply with: node scripts/apply-migration.mjs db/migrations/010_markets_index_chain.sql
alter table markets_index add column if not exists chain_id numeric(78, 0)
-- statement
create index if not exists markets_index_chain_idx on markets_index (chain_id, resolved, resolution_time desc)
