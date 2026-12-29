-- The order list of the Rust server (mainnet/server/src/store.rs), for the mainnet database only. Written, never applied: the
-- owner decides when. Everything here except the signed orders can be read from Arc again.
--
-- Every statement below a table is one method of the store. Each is a single statement, so it happens completely or not at all.

create table exchange_markets (
  id bytea primary key check (octet_length(id) = 32),
  terms_hash bytea not null check (octet_length(terms_hash) = 32),
  trading_ends numeric(20) not null check (trading_ends between 0 and 18446744073709551615),
  close_time numeric(20) not null check (close_time between 0 and 18446744073709551615),
  cancel_time numeric(20) not null check (cancel_time between 0 and 18446744073709551615),
  dispute_window numeric(20) not null check (dispute_window between 0 and 18446744073709551615),
  bond numeric(39) not null check (bond >= 0),
  fee_bps integer not null check (fee_bps between 0 and 200),
  -- The words. Together they are the text behind terms_hash; empty until they are stored.
  category text,
  question text,
  rule text,
  if_unclear text,
  source_name text,
  source_url text,
  -- Everybody is paid.
  finished boolean not null default false
);
-- add_market:    insert into exchange_markets (...) values (...) on conflict (id) do nothing
-- set_terms:     update exchange_markets set category = $2, ... where id = $1 and question is null
-- all_markets:   select ... from exchange_markets
-- finish_market: update exchange_markets set finished = true where id = $1

create table exchange_wallets (
  wallet bytea primary key check (octet_length(wallet) = 20),
  -- Goes up with every order the wallet stores, so two orders at the same moment cannot both count on the same USDC.
  version bigint not null default 0
);

create table exchange_orders (
  hash bytea primary key check (octet_length(hash) = 32),
  -- The place in the line.
  seq bigint generated always as identity unique,
  wallet bytea not null references exchange_wallets (wallet),
  market_id bytea not null references exchange_markets (id),
  buy boolean not null,
  yes boolean not null,
  price_cents smallint not null check (price_cents between 1 and 99),
  amount numeric(39) not null check (amount > 0 and amount % 10000 = 0),
  max_fee_bps integer not null check (max_fee_bps between 0 and 65535),
  expiry numeric(20) not null check (expiry between 0 and 18446744073709551615),
  epoch numeric(20) not null check (epoch between 0 and 18446744073709551615),
  salt numeric(78) not null check (salt >= 0),
  signature bytea not null check (octet_length(signature) between 1 and 8192),
  -- Arc's time in seconds.
  placed_at bigint not null,
  filled numeric(39) not null default 0 check (filled between 0 and amount),
  closed text check (closed in ('filled', 'cancelled', 'expired', 'skipped') or closed ~ '^refused:([1-9]|1[0-4])$')
);
create index exchange_orders_open on exchange_orders (market_id, seq) where closed is null;
create index exchange_orders_wallet on exchange_orders (wallet, placed_at);
create index exchange_orders_traders on exchange_orders (market_id, wallet) where filled > 0;
-- wallet_version: select version from exchange_wallets where wallet = $1                       (no row: 0)
-- insert (two statements in one transaction; the first makes the row that the second locks):
--   insert into exchange_wallets (wallet) values ($1) on conflict do nothing;
--   with there as (select 1 from exchange_orders where hash = $2),
--     moved as (update exchange_wallets set version = version + 1
--               where wallet = $1 and version = $3 and not exists (select 1 from there) returning wallet),
--     stored as (insert into exchange_orders (hash, wallet, ...) select $2, wallet, ... from moved returning 1)
--   select exists (select 1 from there) as already_there, exists (select 1 from stored) as stored;
--   A unique violation on the hash means the same order arrived twice at once: AlreadyThere.
-- update:
--   update exchange_orders set filled = greatest(filled, $2), closed = coalesce(closed, $3) where hash = $1

-- What a wallet signed never changes, what is filled never goes down, and a closed order stays closed.
create function exchange_orders_frozen() returns trigger language plpgsql as $$
begin
  if to_jsonb(new) - 'filled' - 'closed' <> to_jsonb(old) - 'filled' - 'closed' then
    raise exception 'a signed order cannot change';
  end if;
  if new.filled < old.filled or (old.closed is not null and new.closed is distinct from old.closed) then
    raise exception 'an order only goes forward';
  end if;
  return new;
end;
$$;
create trigger exchange_orders_forward before update on exchange_orders
  for each row execute function exchange_orders_frozen();

-- What happened on the exchange (server/src/history.rs). All of it can be read from Arc again.
create table exchange_events (
  block bigint not null check (block >= 0),
  log_index bigint not null check (log_index >= 0),
  at bigint not null,
  tx bytea not null check (octet_length(tx) = 32),
  kind text not null check (kind in ('matched', 'merged', 'paid_out', 'held', 'sent', 'proposed', 'disputed', 'final', 'bond_lost', 'fees_sent')),
  -- Empty for 'held' and 'sent', which belong to a wallet only, and for 'bond_lost' and 'fees_sent'.
  market_id bytea check (octet_length(market_id) = 32),
  -- The waiting order's wallet for 'matched'. Empty for what is about no single wallet's money.
  wallet bytea check (octet_length(wallet) = 20),
  taker bytea check (octet_length(taker) = 20),
  maker_order bytea check (octet_length(maker_order) = 32),
  taker_order bytea check (octet_length(taker_order) = 32),
  maker_buys boolean,
  maker_yes boolean,
  taker_buys boolean,
  taker_yes boolean,
  cents smallint check (cents between 1 and 99),
  -- Tokens for 'matched' and 'merged'.
  amount numeric(39) check (amount > 0),
  fee numeric(39) check (fee >= 0),
  -- For 'proposed' and 'final'.
  outcome text check (outcome in ('yes', 'no', 'cancelled')),
  -- Tokens given up and USDC for 'paid_out'; USDC for 'held', 'sent', 'bond_lost' and 'fees_sent'.
  yes numeric(39) check (yes >= 0),
  no numeric(39) check (no >= 0),
  usdc numeric(39) check (usdc >= 0),
  primary key (block, log_index),
  check ((market_id is null) = (kind in ('held', 'sent', 'bond_lost', 'fees_sent'))),
  check ((wallet is not null) = (kind in ('matched', 'merged', 'paid_out', 'held', 'sent'))),
  check ((outcome is not null) = (kind in ('proposed', 'final'))),
  check (kind <> 'matched' or num_nulls(taker, maker_order, taker_order, maker_buys, maker_yes, taker_buys, taker_yes, cents, amount, fee) = 0),
  check (kind <> 'merged' or amount is not null),
  check (kind <> 'paid_out' or num_nulls(yes, no, usdc) = 0),
  check (kind not in ('held', 'sent', 'bond_lost', 'fees_sent') or usdc is not null)
);
create index exchange_events_market on exchange_events (market_id, block, log_index);
create index exchange_events_wallet on exchange_events (wallet, block, log_index);
create index exchange_events_taker on exchange_events (taker, block, log_index) where taker is not null;

-- One row: the first block whose events are not here.
create table exchange_history (
  only_row boolean primary key default true check (only_row),
  next_block bigint not null check (next_block > 0)
);
-- history_next:  select next_block from exchange_history                                     (no row: 0)
-- add_events (one statement; without a row in `moved` nothing is stored and the answer is false):
--   with moved as (insert into exchange_history (next_block) values ($2 + 1)
--     on conflict (only_row) do update set next_block = greatest(exchange_history.next_block, excluded.next_block)
--       where exchange_history.next_block >= $1 returning 1),
--   stored as (insert into exchange_events (...) select ... from unnest(...) where exists (select 1 from moved)
--     on conflict (block, log_index) do nothing)
--   select exists (select 1 from moved);
-- events:        select ... from exchange_events order by block, log_index
-- market_events: select ... from exchange_events where market_id = $1 order by block, log_index
-- wallet_events: select ... from exchange_events where wallet = $1 or taker = $1 order by block, log_index
-- traders:       select wallet from exchange_orders where market_id = $1 and filled > 0
--                union select wallet from exchange_events where market_id = $1 and kind = 'matched'
--                union select taker from exchange_events where market_id = $1 and kind = 'matched'

-- One row: who may send now, and the transaction under way. A turn runs out by itself, by the clock of the database.
create table exchange_sender (
  only_row boolean primary key default true check (only_row),
  turn_of bigint,
  turn_until timestamptz,
  -- The job, what its orders had filled before, the call, the number (nonce), every signed copy, and whether it may have been
  -- sent. Null when nothing is under way.
  pending jsonb
);
insert into exchange_sender default values;
-- take_turn:   update exchange_sender set turn_of = $1, turn_until = now() + $2 where turn_until is null or turn_until <= now() returning 1
-- end_turn:    update exchange_sender set turn_of = null, turn_until = null where turn_of = $1
-- pending:     select pending from exchange_sender
-- set_pending: update exchange_sender set pending = $2 where turn_of = $1 and turn_until > now() returning 1
