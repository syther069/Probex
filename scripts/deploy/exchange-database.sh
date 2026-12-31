#!/usr/bin/env bash
# The database of the exchange server: make the tables once, look at them, save a copy. docs/mainnet/exchange-runbook.md
#   bash scripts/deploy/exchange-database.sh try              runs the file and takes everything back. Changes nothing
#   bash scripts/deploy/exchange-database.sh apply            the same, and keeps it. Asks once. Only on an empty database
#   bash scripts/deploy/exchange-database.sh check            are the tables there, and whose are they
#   bash scripts/deploy/exchange-database.sh backup <folder>  saves everything to one file and reads it again
# It asks for the address of the database and shows nothing while you paste. The address holds a password: it is not stored, not
# printed and not visible in the list of running programs. It needs psql and pg_dump (PG_BIN names their folder).
set -euo pipefail
cd "$(dirname "$0")/../.."
stop() { echo "STOP: $*" >&2; exit 1; }
WHAT="${1:-}"
case "$WHAT" in try|apply|check|backup) ;; *) echo "usage: bash scripts/deploy/exchange-database.sh try | apply | check | backup <folder>" >&2; exit 2 ;; esac
[ "$WHAT" != backup ] || [ -d "${2:-}" ] || stop "name a folder that exists, outside this repository"
# Postgres programs that are only unpacked in the folder tools of this user are found too.
if [ -z "${PG_BIN:-}" ] && ! command -v psql >/dev/null; then for d in "$HOME"/tools/postgres-*/bin; do [ -d "$d" ] && PG_BIN="$d"; done; fi
[ -z "${PG_BIN:-}" ] || export PATH="$PG_BIN:$PATH"
for tool in psql pg_dump pg_restore node; do command -v "$tool" >/dev/null || stop "$tool is not installed, or PG_BIN does not name its folder"; done
FILE=mainnet/server/migrations/001_orders.sql

read -rs -p "Paste the address of the EXCHANGE database (postgresql://...): " ADDRESS || true; echo
# Takes the address apart, so no program gets it as an argument, and compares it with the databases of the website.
facts="$(ADDRESS="$ADDRESS" node -e '
const fs = require("fs");
const read = (text) => { try { const u = new URL(text.trim()); return /^postgres(ql)?:$/.test(u.protocol) && u.hostname && u.pathname.length > 1 ? u : null; } catch { return null; } };
const u = read(process.env.ADDRESS);
if (!u) { console.log("bad"); process.exit(); }
if (u.hostname.includes("-pooler.")) { console.log("pooler"); process.exit(); }
const same = (x) => `${x.hostname.replace("-pooler.", ".")}${x.pathname}`.toLowerCase();
for (const file of [".env.local", ".env"]) {
  if (!fs.existsSync(file)) continue;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*["\x27]?([^"\x27\s]+)/.exec(line);
    const other = m && m[1] !== "EXCHANGE_DATABASE_URL" && read(m[2]);
    if (other && same(other) === same(u)) { console.log(`website ${m[1]}`); process.exit(); }
  }
}
const local = ["127.0.0.1", "localhost"].includes(u.hostname);
console.log(["ok", u.hostname, u.port || 5432, decodeURIComponent(u.username), decodeURIComponent(u.password), decodeURIComponent(u.pathname.slice(1)), local ? "disable" : "require"].join("\n"));
' | tr -d '\r')"
unset ADDRESS
case "$facts" in
  bad*) stop "that is not the address of a Postgres database" ;;
  pooler*) stop "this is the pooled address. In Neon switch \"Connection pooling\" off and copy the address again" ;;
  website*) stop "this is a database of the website (${facts#website }). The exchange needs one of its own" ;;
esac
{ read -r _; read -r PGHOST; read -r PGPORT; read -r PGUSER; read -r PGPASSWORD; read -r PGDATABASE; read -r PGSSLMODE; } <<<"$facts"
export PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE PGSSLMODE PGCONNECT_TIMEOUT=15 PGCLIENTENCODING=UTF8
[ "$PGSSLMODE" = disable ] || export PGCHANNELBINDING=require
unset facts
ask() { psql -X -q -A -t -v ON_ERROR_STOP=1 -c "$1" 2>/dev/null | tr -d '\r'; }
[ "$(ask 'select 1')" = 1 ] || stop "the database does not answer, or refuses the password"

tables="$(ask "select coalesce(string_agg(table_name, ' ' order by table_name), '') from information_schema.tables where table_schema not in ('pg_catalog', 'information_schema')")"
wanted="$(sed -n 's/^create table \([a-z_]*\).*/\1/p' "$FILE" | sort | tr '\n' ' ' | sed 's/ $//')"
[ -n "$wanted" ] || stop "$FILE makes no tables"

if [ "$WHAT" = check ] || [ "$WHAT" = backup ]; then
  [ "$tables" = "$wanted" ] || stop "the tables are not those of $FILE. Found: ${tables:-none}"
  echo "The $(wc -w <<<"$wanted" | tr -d ' ') tables of the exchange are there, and no others."
  if [[ " $wanted " == *" exchange_about "* ]]; then
    ask "select 'Version ' || version || ', ' || coalesce('used by the exchange 0x' || encode(exchange, 'hex') || ' on chain ' || chain_id, 'not used by any exchange yet') from exchange_about"
  fi
  ask "select 'Markets: ' || (select count(*) from exchange_markets) || ', orders: ' || (select count(*) from exchange_orders)"
  [ "$WHAT" = backup ] || exit 0
  copy="$(cd "$2" && pwd)/exchange-$(date +%Y%m%d-%H%M%S).dump"
  case "$copy" in "$(pwd)"/*) stop "not inside this repository: signed orders do not belong there" ;; esac
  pg_dump -Fc --no-owner --no-privileges -f "$copy" || stop "the copy was not made"
  parts="$(pg_restore --list "$copy" | grep -c 'TABLE DATA')" || true
  [ "$parts" = "$(wc -w <<<"$wanted" | tr -d ' ')" ] || stop "the copy cannot be read again"
  echo "Saved and read again: $copy"
  exit 0
fi

[ -z "$tables" ] || stop "this database is not empty, so it may be another one. Nothing was changed. Found: $(cut -c1-120 <<<"$tables")"
run() { # rollback or commit: all of the file or nothing
  { echo "begin;"; tr -d '\r' < "$FILE" | grep -vxE '(begin|commit);'; echo "$1;"; } | psql -X -q -v ON_ERROR_STOP=1 -f - 2>&1 >/dev/null
}
out="$(run rollback)" || { grep ERROR <<<"$out" | head -3 >&2; stop "the file does not run on this database. Nothing was changed"; }
echo "Tried: every table can be made. Nothing was changed."
[ "$WHAT" = apply ] || { echo "To do it: the same command with apply"; exit 0; }
read -r -p "Make the tables for good in this empty database? Type YES: " answer || true
[ "$answer" = YES ] || stop "you did not type YES. Nothing was changed"
out="$(run commit)" || { grep ERROR <<<"$out" | head -3 >&2; stop "it did not work, and nothing was changed"; }
echo "Done. Look at it: bash scripts/deploy/exchange-database.sh check"
