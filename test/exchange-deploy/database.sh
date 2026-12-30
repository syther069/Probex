#!/usr/bin/env bash
# Tries scripts/deploy/exchange-database.sh on a throwaway Postgres on this computer, port 55434.
#   PG_BIN=<folder of the Postgres 17 programs> bash test/exchange-deploy/database.sh <empty folder>
set -euo pipefail
cd "$(dirname "$0")/../.."
export PATH="${PG_BIN:?the folder of the Postgres programs}:$PATH" LC_ALL=C
WORK="${1:?an empty folder}"; mkdir -p "$WORK/copies"; WORK="$(cd "$WORK" && pwd)"
D="$(cygpath -m "$WORK" 2>/dev/null || echo "$WORK")/data"; Q=(-X -q -A -t -h 127.0.0.1 -p 55434 -U probex_test)
fail() { echo "FAILED: $*" >&2; exit 1; }
initdb -D "$D" -U probex_test -A trust -E UTF8 --no-locale > "$WORK/initdb.log"
pg_ctl -D "$D" -o "-p 55434 -c listen_addresses=127.0.0.1" -l "$WORK/pg.log" -w start > /dev/null
restore=""
trap 'pg_ctl -D "$D" -m fast stop > /dev/null 2>&1 || true; [ -z "$restore" ] || rm -f .env.local' EXIT
for db in exchange testnet restored; do createdb -h 127.0.0.1 -p 55434 -U probex_test "$db"; done
at() { echo "postgresql://probex_test:hidden@127.0.0.1:55434/$1"; }
# expect <yes|no> <words> <database> <answer after the address> <arguments...>
expect() {
  local ok="$1" words="$2" db="$3" answer="$4" out code=0; shift 4
  out="$(printf '%s\n%s\n' "$db" "$answer" | bash scripts/deploy/exchange-database.sh "$@" 2>&1)" || code=$?
  { [ "$ok" = yes ] && [ $code = 0 ]; } || { [ "$ok" = no ] && [ $code = 1 ]; } || { echo "$out"; fail "exit $code: $*"; }
  grep -qF "$words" <<<"$out" || { echo "$out"; fail "expected: $words"; }
  ! grep -q hidden <<<"$out" || fail "the password was printed"
  echo "ok: $* -> $words"
}
psql "${Q[@]}" -d testnet -c "create table markets (id int)"
E="$(at exchange)"
expect no "that is not the address" "hidden" "" try
expect no "does not answer" "postgresql://a:hidden@127.0.0.1:1/x" "" try
expect no "not empty" "$(at testnet)" YES apply
if [ ! -e .env.local ]; then
  restore=yes; echo "DATABASE_URL=\"$E\"" > .env.local
  expect no "a database of the website (DATABASE_URL)" "$E" "" try
  rm -f .env.local; restore=""
fi
expect no "the tables are not those" "$E" "" check
expect yes "Nothing was changed" "$E" "" try
expect no "you did not type YES" "$E" no apply
[ -z "$(psql "${Q[@]}" -d exchange -c "select table_name from information_schema.tables where table_schema='public'")" ] || fail "try left a table"
expect yes "Done." "$E" YES apply
expect no "not empty" "$E" YES apply
expect yes "and no others" "$E" "" check
psql "${Q[@]}" -d exchange -c "insert into exchange_wallets (wallet, version) values (decode(repeat('ab', 20), 'hex'), 1)"
expect no "not inside this repository" "$E" "" backup docs
expect yes "Saved and read again" "$E" "" backup "$WORK/copies"
pg_restore -h 127.0.0.1 -p 55434 -U probex_test -d restored --no-owner "$WORK"/copies/*.dump
[ "$(psql "${Q[@]}" -d restored -c "select encode(wallet, 'hex') from exchange_wallets" | tr -d '\r')" = "$(printf 'ab%.0s' $(seq 20))" ] || fail "the copy lost a row"
expect yes "and no others" "$(at restored)" "" check
echo "DATABASE PRACTICE PASSED"
