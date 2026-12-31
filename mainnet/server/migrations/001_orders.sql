-- The tables of the Rust server (mainnet/server/src/postgres.rs), for the mainnet database only. The server never runs this
-- file and never makes or changes a table: the owner decides when it is applied. All of it is applied, or nothing.
--
-- Everything here except the signed orders and the words of the markets can be read from Arc again.
--
-- Every method of the store is one statement, so it happens completely or not at all, and no lock ever waits for the network.
-- The functions are those that need more than one step.

begin;

-- One row. The server checks it on every new connection.
create table exchange_about (
  only_row boolean primary key default true check (only_row),
  -- Goes up with every change of these tables. A server works only with its own number, `VERSION` in postgres.rs.
  version integer not null,
  -- Written by the first server that uses this database. Orders of another exchange must never end up here.
  chain_id numeric(20) check (chain_id between 1 and 18446744073709551615),
  exchange bytea check (octet_length(exchange) = 20),
  check ((chain_id is null) = (exchange is null))
);
insert into exchange_about (version) values (1);

create table exchange_markets (
  id bytea primary key check (octet_length(id) = 32),
  added bigint generated always as identity unique,
  terms_hash bytea not null check (octet_length(terms_hash) = 32),
  trading_ends numeric(20) not null check (trading_ends between 0 and 18446744073709551615),
  close_time numeric(20) not null check (close_time between 0 and 18446744073709551615),
  cancel_time numeric(20) not null check (cancel_time between 0 and 18446744073709551615),
  dispute_window numeric(20) not null check (dispute_window between 0 and 18446744073709551615),
  bond numeric(39) not null check (bond >= 0),
  fee_bps integer not null check (fee_bps between 0 and 200),
  -- The words. Together they are the text behind terms_hash. All of them or none.
  category text,
  question text,
  rule text,
  if_unclear text,
  source_name text,
  source_url text,
  -- Everybody is paid.
  finished boolean not null default false,
  -- Taken off the list by the owner before its first match. For good.
  hidden boolean not null default false,
  check (num_nulls(category, question, rule, if_unclear, source_name, source_url) in (0, 6))
);

-- What a market is about never changes: its id is the hash of it, and people signed orders for that id.
create function exchange_markets_frozen() returns trigger language plpgsql as $$
begin
  if to_jsonb(new) - array['finished', 'hidden', 'category', 'question', 'rule', 'if_unclear', 'source_name', 'source_url']
     <> to_jsonb(old) - array['finished', 'hidden', 'category', 'question', 'rule', 'if_unclear', 'source_name', 'source_url']
     or (old.question is not null and (new.category, new.question, new.rule, new.if_unclear, new.source_name, new.source_url)
       is distinct from (old.category, old.question, old.rule, old.if_unclear, old.source_name, old.source_url))
     or (old.finished and not new.finished) or (old.hidden and not new.hidden) then
    raise exception 'a market cannot change';
  end if;
  return new;
end;
$$;
create trigger exchange_markets_forward before update on exchange_markets
  for each row execute function exchange_markets_frozen();

-- 'new', 'there' (a market without words gets them, otherwise nothing changes) or 'hidden' (nothing changes).
create function exchange_add_market(
  p_id bytea, p_terms_hash bytea, p_trading_ends numeric, p_close_time numeric, p_cancel_time numeric, p_dispute_window numeric,
  p_bond numeric, p_fee_bps integer, p_category text, p_question text, p_rule text, p_if_unclear text, p_source_name text,
  p_source_url text
) returns text language plpgsql as $$
declare
  is_hidden boolean;
begin
  insert into exchange_markets (id, terms_hash, trading_ends, close_time, cancel_time, dispute_window, bond, fee_bps,
      category, question, rule, if_unclear, source_name, source_url)
    values (p_id, p_terms_hash, p_trading_ends, p_close_time, p_cancel_time, p_dispute_window, p_bond, p_fee_bps,
      p_category, p_question, p_rule, p_if_unclear, p_source_name, p_source_url)
    on conflict (id) do nothing;
  if found then
    return 'new';
  end if;
  select hidden into strict is_hidden from exchange_markets where id = p_id for update;
  if is_hidden then
    return 'hidden';
  end if;
  update exchange_markets set category = p_category, question = p_question, rule = p_rule, if_unclear = p_if_unclear,
      source_name = p_source_name, source_url = p_source_url
    where id = p_id and question is null and p_question is not null;
  return 'there';
end;
$$;

create table exchange_wallets (
  wallet bytea primary key check (octet_length(wallet) = 20),
  -- Goes up with every order the wallet stores, so two orders at the same moment cannot both count on the same USDC.
  version bigint not null check (version > 0)
);

-- One row: the last place in the line. An order takes it and keeps the row locked until it is stored for good, so nobody ever
-- sees a place before all earlier ones. An identity number could show up late: it is given before the order is stored.
create table exchange_line (
  only_row boolean primary key default true check (only_row),
  last_seq bigint not null check (last_seq >= 0)
);
insert into exchange_line (last_seq) values (0);

create table exchange_orders (
  hash bytea primary key check (octet_length(hash) = 32),
  -- The place in the line.
  seq bigint not null unique check (seq > 0),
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
  placed_at bigint not null check (placed_at >= 0),
  filled numeric(39) not null default 0 check (filled between 0 and amount),
  closed text check (closed in ('filled', 'cancelled', 'expired', 'skipped') or closed ~ '^refused:([1-9]|1[0-4])$')
);
create index exchange_orders_open on exchange_orders (market_id, seq) where closed is null;
create index exchange_orders_wallet on exchange_orders (wallet, placed_at);
create index exchange_orders_traders on exchange_orders (market_id, wallet) where filled > 0;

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

-- 'stored', or, with nothing changed: 'there' (this very order), 'changed' (the wallet is not at p_version any more) or
-- 'no_market'. Each step sees everything that was stored before it got the line.
create function exchange_place(
  p_version bigint, p_hash bytea, p_wallet bytea, p_market_id bytea, p_buy boolean, p_yes boolean, p_price_cents smallint,
  p_amount numeric, p_max_fee_bps integer, p_expiry numeric, p_epoch numeric, p_salt numeric, p_signature bytea,
  p_placed_at bigint, p_filled numeric, p_closed text
) returns text language plpgsql as $$
declare
  last bigint;
begin
  select last_seq into strict last from exchange_line for update;
  if exists (select 1 from exchange_orders where hash = p_hash) then
    return 'there';
  end if;
  if coalesce((select version from exchange_wallets where wallet = p_wallet), 0) <> p_version then
    return 'changed';
  end if;
  if not exists (select 1 from exchange_markets where id = p_market_id and not hidden) then
    return 'no_market';
  end if;
  update exchange_line set last_seq = last + 1;
  insert into exchange_wallets as w (wallet, version) values (p_wallet, 1)
    on conflict (wallet) do update set version = w.version + 1;
  insert into exchange_orders (hash, seq, wallet, market_id, buy, yes, price_cents, amount, max_fee_bps, expiry, epoch, salt,
      signature, placed_at, filled, closed)
    values (p_hash, last + 1, p_wallet, p_market_id, p_buy, p_yes, p_price_cents, p_amount, p_max_fee_bps, p_expiry, p_epoch,
      p_salt, p_signature, p_placed_at, p_filled, p_closed);
  return 'stored';
end;
$$;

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

-- One row: who may send now, and the transaction under way. A turn runs out by itself, by the clock of the database.
create table exchange_sender (
  only_row boolean primary key default true check (only_row),
  turn_of bigint,
  turn_until timestamptz,
  -- The job, what its orders had filled before, the call, the number (nonce), every signed copy, and whether it may have been
  -- sent. Null when nothing is under way.
  pending jsonb,
  check ((turn_of is null) = (turn_until is null))
);
insert into exchange_sender default values;

-- Takes a market off the list for good and closes its orders. False, and nothing changes, without the turn.
create function exchange_hide_market(p_who bigint, p_id bytea) returns boolean language plpgsql as $$
begin
  perform 1 from exchange_sender where turn_of = p_who and turn_until > clock_timestamp() for update;
  if not found then
    return false;
  end if;
  -- An order that is being stored now is closed too, and none can come after it.
  perform 1 from exchange_line for update;
  update exchange_markets set hidden = true where id = p_id and not hidden;
  update exchange_orders set closed = 'expired' where market_id = p_id and closed is null;
  return true;
end;
$$;

commit;
