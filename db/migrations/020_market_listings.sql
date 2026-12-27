-- Listings: future V3 markets that are shown on the site before they exist on Arc. For the mainnet database only:
--   node scripts/apply-migration.mjs db/migrations/020_market_listings.sql --network mainnet
-- The market id is worked out from the listing id, so a listing and its market share one address on the site, and the
-- factory refuses a second market for the same listing.
create table if not exists market_listings (
  id uuid primary key,
  chain_id bigint not null check (chain_id = 5042),
  market_id text not null unique check (market_id ~ '^0x[0-9a-f]{64}$'),
  status text not null default 'listed' check (status in ('listed', 'opened', 'withdrawn')),
  kind text not null check (kind in ('price', 'event')),
  category text not null check (category in ('CRYPTO', 'SPORTS', 'POLITICS', 'TECHNOLOGY', 'ECONOMICS', 'CULTURE')),
  question text not null,
  rule text not null,
  if_unclear text not null,
  source_name text not null,
  source_url text not null,
  symbol text,
  threshold double precision,
  -- Unix seconds.
  close_time bigint not null,
  -- Event listings: the owner opened the source and confirmed that it publishes this result at the close time.
  source_checked boolean not null,
  -- Everything that is sent to Arc when it opens, except the seed, and the hash of it.
  params jsonb not null,
  fingerprint text not null check (fingerprint ~ '^0x[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  opened_at timestamptz
);
-- statement
create unique index if not exists market_listings_live_question_uniq on market_listings (lower(question)) where status in ('listed', 'opened');
-- statement
create index if not exists market_listings_status_idx on market_listings (status, close_time);
-- statement
-- Terms are fixed when the listing is published. Only the status moves, once, away from 'listed'.
create or replace function market_listings_frozen() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'a listing cannot be deleted';
  end if;
  if to_jsonb(new) - 'status' - 'opened_at' <> to_jsonb(old) - 'status' - 'opened_at' then
    raise exception 'the terms of a listing cannot change';
  end if;
  if old.status <> 'listed' and new.status <> old.status then
    raise exception 'a listing that was opened or withdrawn stays that way';
  end if;
  return new;
end;
$$;
-- statement
drop trigger if exists market_listings_no_change on market_listings;
-- statement
create trigger market_listings_no_change before update or delete on market_listings
  for each row execute function market_listings_frozen();
-- statement
-- Who asked for a listing to be opened: one row per wallet. The number is shown to the owner only.
create table if not exists listing_requests (
  market_id text not null references market_listings(market_id),
  wallet text not null check (wallet ~ '^0x[0-9a-f]{40}$'),
  asked_at timestamptz not null default now(),
  primary key (market_id, wallet)
);
-- statement
create index if not exists listing_requests_wallet_idx on listing_requests (wallet, asked_at);
-- statement
create index if not exists listing_requests_asked_idx on listing_requests (asked_at);
