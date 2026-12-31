#!/usr/bin/env bash
# The mainnet database of the website (AI forecasts of mainnet markets): makes its tables once and gives its address to the live
# site on Vercel. It asks for the address and shows nothing while you paste. The address is not stored here and not printed.
#   bash scripts/deploy/site-database.sh          tries the tables and changes nothing
#   bash scripts/deploy/site-database.sh --go     sets DATABASE_URL_MAINNET for production and makes them in the empty database
# A new setting counts from the next build of the site on. It needs the Vercel command, signed in.
set -euo pipefail
cd "$(dirname "$0")/../.."
stop() { echo "STOP: $*" >&2; exit 1; }
PROJECT="${SITE_PROJECT:-arc-signal}" TEAM="${SITE_TEAM:-team_gLl5o244KkFFm1fswgZiy8C8}"
[ "${1:-}" = "" ] || [ "${1:-}" = --go ] || stop "usage: bash scripts/deploy/site-database.sh [--go]"
read -rs -p "Paste the address of the new database probex-mainnet-site (postgresql://...): " ADDRESS || true; echo
ADDRESS="$(tr -d '[:space:]' <<<"$ADDRESS")"
[[ "$ADDRESS" =~ ^postgres(ql)?://[^@]+@[^/]+/.+ ]] || stop "that is not the address of a Postgres database"
export DATABASE_URL_MAINNET="$ADDRESS"
# Its own words are shown, but never a line with an address in it.
setup() { node scripts/setup-empty-database.mjs --network mainnet "$@" 2>&1 | sed -E 's|postgres(ql)?://[^ ]+|<address>|g'; }
setup || stop "the database cannot be used. Nothing was changed"
[ "${1:-}" = --go ] || { echo "Nothing was changed. To do it: the same command with --go"; exit 0; }
# First the address, then the tables: when something fails in between, the same command can simply run again.
printf '%s' "$ADDRESS" | vercel env add DATABASE_URL_MAINNET --environment production --type secret --force --yes --project "$PROJECT" --scope "$TEAM" --non-interactive >/dev/null 2>&1 \
  || stop "Vercel did not take the address, and no table was made. Run: vercel login, and tell Claude"
setup --apply --yes || stop "the tables were not made. Run this again"
echo "Done. The tables are made, and the live site gets the database with its next build."
