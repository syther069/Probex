-- Rebuild plan Phase 1 task 2b: make markets_index.chain_id required.
-- Apply ONLY after scripts/backfill-market-chains.mts --apply has tagged every row. The statement fails (and nothing
-- changes) if any row still has a NULL chain_id. Apply with: node scripts/apply-migration.mjs db/migrations/011_markets_index_chain_not_null.sql
alter table markets_index alter column chain_id set not null
