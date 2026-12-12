-- X Intents V2 Stage A (plan phase 1): honest sentiment, per-topic evidence and activity tracking on x_intents.
-- Additive and idempotent: one relaxed NOT NULL and new nullable columns. Existing rows keep their values; the app reads
-- a missing state as "older row" (a legacy x_lean of exactly 0.5 was the old "unknown" fallback and is shown as unknown).
-- x_lean: null now means Grok gave no lean. The existing check (0..1) still applies to non-null values.
alter table x_intents alter column x_lean drop not null
-- statement
alter table x_intents add column if not exists x_lean_state text
  check (x_lean_state in ('available', 'insufficient', 'unknown', 'unavailable', 'stale'))
-- statement
-- Discovery evidence per topic (why trending, sample, arguments, topic-only citations); counter-case citations apart.
alter table x_intents add column if not exists evidence jsonb
-- statement
alter table x_intents add column if not exists counter_citations jsonb not null default '[]'::jsonb
-- statement
-- Activity: when the topic was last seen in a scan, last checked successfully, last failed, and the resulting state.
alter table x_intents add column if not exists activity_state text
  check (activity_state in ('active', 'cooling', 'awaiting_update', 'stale', 'unknown'))
-- statement
alter table x_intents add column if not exists last_observed_at timestamptz
-- statement
alter table x_intents add column if not exists last_verified_at timestamptz
-- statement
alter table x_intents add column if not exists last_verify_failed_at timestamptz
-- statement
alter table x_intents add column if not exists heat_history jsonb not null default '[]'::jsonb
