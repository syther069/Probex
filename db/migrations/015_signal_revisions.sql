-- AI forecast revisions: an agent may record a new signal on the same market, linked to its previous one by previous_signal_id.
-- Signals stay immutable. The one-signal-per-agent-per-market rule becomes: one ROOT signal per agent and market, and a
-- linear chain (each signal has at most one successor). Two racing refreshes cannot both insert a successor.
-- Idempotent. 001 declared `unique (market_id, agent_id)` unnamed, so Postgres named it ai_signals_market_id_agent_id_key.
alter table ai_signals drop constraint if exists ai_signals_market_id_agent_id_key;
-- statement
create unique index if not exists ai_signals_one_root_per_agent on ai_signals (market_id, agent_id) where previous_signal_id is null;
-- statement
create unique index if not exists ai_signals_one_successor on ai_signals (previous_signal_id) where previous_signal_id is not null;
