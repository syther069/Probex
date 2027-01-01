-- What visitors write on the Support page (server/src/support.rs). An addition to 001_orders.sql for the same database: it changes
-- nothing that is there, so the number in exchange_about stays. All of it is applied, or nothing.

begin;

create table support_messages (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null check (kind in ('problem', 'market', 'money', 'idea', 'other')),
  network text not null check (network in ('testnet', 'mainnet')),
  message text not null check (char_length(message) between 10 and 4000),
  contact text not null default '' check (char_length(contact) <= 200),
  -- What the visitor wrote. Nobody checked that the wallet is theirs.
  wallet text not null default '' check (wallet = '' or wallet ~ '^0x[0-9a-f]{40}$'),
  link text not null default '' check (char_length(link) <= 500),
  done boolean not null default false
);
create index support_messages_at on support_messages (at);

commit;
