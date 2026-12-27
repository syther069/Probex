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

-- One waiting order that was filled, as Arc did it. Everything here can be read from Arc's events again.
create table exchange_trades (
  nonce bigint not null,
  maker bytea not null references exchange_orders (hash),
  taker bytea not null references exchange_orders (hash),
  market_id bytea not null references exchange_markets (id),
  amount numeric(39) not null check (amount > 0),
  yes_cents smallint not null check (yes_cents between 1 and 99),
  maker_usdc numeric(39) not null,
  taker_usdc numeric(39) not null,
  fee numeric(39) not null,
  volume numeric(39) not null,
  at bigint not null,
  tx bytea check (octet_length(tx) = 32),
  primary key (nonce, maker)
);
create index exchange_trades_market on exchange_trades (market_id, at);
-- add_trades: insert into exchange_trades (...) values (...), (...) on conflict (nonce, maker) do nothing
-- trades:     select ... from exchange_trades where market_id = $1 order by at, nonce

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
