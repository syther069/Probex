#!/usr/bin/env bash
# Tries scripts/deploy/exchange-host.sh against stand-ins for `vercel` and `curl`, with a throwaway Postgres (port 55434) and a
# keystore of anvil's public test keys. Nothing leaves this computer.
#   PG_BIN=<folder of the Postgres 17 programs> bash test/exchange-deploy/host.sh <empty folder>
set -euo pipefail
cd "$(dirname "$0")/../.."
FROM="$(pwd)"; WORK="${1:?an empty folder}"; mkdir -p "$WORK/bin" "$WORK/keys" "$WORK/state"; WORK="$(cd "$WORK" && pwd)"; R="$WORK/repo"
REAL="$(command -v vercel || true)"
export PATH="${PG_BIN:?the folder of the Postgres programs}:$PATH" LC_ALL=C
fail() { echo "FAILED: $*" >&2; exit 1; }
W="test test test test test test test test test test test junk"
OPERATOR=0xaEc2eDc2285Cb58Ef11825020B3aE8f7eF5D69ce EXCHANGE=0x8d1aF44cCB11E5A0Cc4F99DA689392Be1a55A7d3
T1=0x56bfd4d733941775A3a425bC9159Cf1f9B349bce T2=0xD872476FA8f644936373D0bEceF86F6cAe29fF8a

# A repository as the owner's, with only what the script reads.
mkdir -p "$R/mainnet/core" "$R/mainnet/server/src" "$R/mainnet/server/migrations" "$R/src/lib" "$R/scripts/deploy" "$R/deployments" "$R/.vercel"
cp mainnet/{Cargo.toml,Cargo.lock,Dockerfile,.dockerignore,vercel.json} "$R/mainnet/"; cp mainnet/server/migrations/001_orders.sql "$R/mainnet/server/migrations/"
cp scripts/deploy/exchange-{host,database}.sh "$R/scripts/deploy/"; cp .gitignore "$R/"
echo '// core' > "$R/mainnet/core/lib.rs"; echo 'pub const MAINNET_OPEN: bool = false;' > "$R/mainnet/server/src/config.rs"
echo "export const MAINNET_EXCHANGE: X = '$EXCHANGE';" > "$R/src/lib/networks.ts"
cat > "$R/deployments/arc-5042-exchange-trial.json" <<J
{"chainId":5042,"exchange":"$EXCHANGE","firstBlock":39067859,"wallets":{"admin":"0x67F8F9372024450ce51FdFd55dD5e1FE08762b90","arbiter":"0xEcEC21fafBB0CCbce593ADf563a3eC0eD86165F4","proposer":"0x9F5eC7Bf27d202fA868644030e1C1e90aFD5f1aE","pauser":"0x999f3c64fc060CbEa8f93165B34cc1460d2d7eb1","operator":"$OPERATOR","treasury":"0x67F8F9372024450ce51FdFd55dD5e1FE08762b90","deployer":"0x25E56a4625293Fa350F3c754ec21a7Ad0BF20C35"}}
J
echo '{"projects":[{"id":"prj_website","name":"website","directory":".","orgId":"team_owner"}]}' > "$R/.vercel/repo.json"
git -C "$R" init -q; commit() { git -C "$R" add -A; git -C "$R" -c user.name=t -c user.email=t@t commit -qm x; }; commit

for k in 702:probex-operator 709:other; do cast wallet import "${k#*:}" --keystore-dir "$WORK/keys" --mnemonic "$W" --mnemonic-index "${k%:*}" --unsafe-password "a hidden password" >/dev/null; done
KEY="$(cast wallet private-key --mnemonic "$W" --mnemonic-index 702 | grep -oE '0x[0-9a-f]{64}')"

# The stand-in for vercel writes down every call, and keeps projects and settings in files.
cat > "$WORK/bin/vercel" <<'V'
#!/usr/bin/env bash
S="$STATE"; printf '%s\n' "$*" >> "$S/calls"
all=" $* "
case "$1 ${2:-}" in
  "whoami "*) [ ! -f "$S/signed-out" ] ;;
  "api /v9/projects/"*) p="${2#/v9/projects/}"
    if [[ "$all" == *" -X PATCH "* ]]; then cat > "$S/protection"; exit; fi
    case "$p" in */domains) echo '{"domains":[{"name":"old.vercel.app","redirect":"x"},{"name":"probex-exchange-two.vercel.app","redirect":null,"gitBranch":null}]}' ;;
      *) [ -f "$S/project-$p" ] && cat "$S/project-$p" || { echo '{"error":{"code":"not_found"}}'; exit 1; } ;; esac ;;
  "project create") echo "{\"id\":\"prj_new\",\"name\":\"$3\",\"framework\":null}" > "$S/project-$3" ;;
  "env add") cat > "$S/env-$3"; sed -E 's/.* --type ([a-z]+) .*/\1/' <<<"$all" > "$S/type-$3" ;;
  "deploy --prod") d="$(sed -E 's/.* --cwd ([^ ]+) .*/\1/' <<<"$all")"; (cd "$d" && find . -type f | sort) > "$S/sent"; [ ! -f "$S/no-build" ] || { echo "Error: cargo build failed" >&2; exit 1; } ;;
  *) echo "unknown: $*" >&2; exit 9 ;;
esac
V
# The stand-in for the server: only the right secret gets an answer.
cat > "$WORK/bin/curl" <<'C'
#!/usr/bin/env bash
S="$STATE"; printf 'curl %s\n' "$*" >> "$S/calls"; said="$(cat)"
[ ! -f "$S/broken" ] || { printf 'oops\n500'; exit; }
[ ! -f "$S/login" ] || { printf '<!doctype html><html>Log in to Vercel</html>\n401'; exit; }
if [ -f "$S/open-door" ] || [ "$said" = "header = \"Authorization: Bearer $(cat "$S/env-EXCHANGE_SITE_SECRET")\"" ]; then
  n="$(tr ',' '\n' < "$S/env-EXCHANGE_WALLETS" | grep -c 0x)"; [ "$(cat "$S/env-EXCHANGE_WALLETS")" != everyone ] || n=null
  printf '{"chainId":5042,"exchange":"%s","operator":"%s","tradingWallets":%s}\n200' "$(cat "$S/env-EXCHANGE_ADDRESS")" "$(cat "$S/operator")" "$n"
else printf '{"error":"unauthorized"}\n401'; fi
C
chmod +x "$WORK/bin/"*
export STATE="$WORK/state" KEYSTORE_DIR="$(cygpath -m "$WORK/keys" 2>/dev/null || echo "$WORK/keys")" PAUSE=0 PATH="$WORK/bin:$PATH"

echo "$OPERATOR" > "$STATE/operator"

D="$(cygpath -m "$WORK" 2>/dev/null || echo "$WORK")/data"
initdb -D "$D" -U probex_test -A trust -E UTF8 --no-locale > "$WORK/initdb.log"
pg_ctl -D "$D" -o "-p 55434 -c listen_addresses=127.0.0.1" -l "$WORK/pg.log" -w start > /dev/null
trap 'pg_ctl -D "$D" -m fast stop > /dev/null 2>&1 || true' EXIT
for db in exchange website foreign; do createdb -h 127.0.0.1 -p 55434 -U probex_test "$db"; done
Q=(psql -X -q -A -t -h 127.0.0.1 -p 55434 -U probex_test)
"${Q[@]}" -d website -c "create table markets (id int)"
"${Q[@]}" -d foreign -f "$FROM/mainnet/server/migrations/001_orders.sql" >/dev/null 2>&1
"${Q[@]}" -d foreign -c "update exchange_about set chain_id = 5042, exchange = decode(repeat('ab', 20), 'hex')"
at() { echo "postgresql://probex_test:hiddenword@127.0.0.1:55434/$1"; }

# expect <yes|no> <words> <password> <database> <arguments...>
expect() {
  local ok="$1" words="$2" pass="$3" db="$4" out code=0; shift 4
  out="$(printf '%s\n%s\n' "$pass" "$db" | bash "$R/scripts/deploy/exchange-host.sh" "$@" 2>&1)" || code=$?
  { [ "$ok" = yes ] && [ $code = 0 ]; } || { [ "$ok" = no ] && [ $code = 1 ]; } || { echo "$out"; fail "exit $code, expected: $words"; }
  grep -qF -- "$words" <<<"$out" || { echo "$out"; fail "expected: $words"; }
  for secret in "${KEY:2}" "a hidden password" hiddenword "$(cat "$STATE/env-EXCHANGE_SITE_SECRET" 2>/dev/null || echo none-yet)"; do
    ! grep -qF -- "$secret" <<<"$out" || fail "a secret was shown"
    ! grep -qF -- "$secret" "$STATE/calls" 2>/dev/null || fail "a secret was an argument of a program"
  done
  echo "ok: $words"; LAST="$out"
}
untouched() { ! grep -qE "project create|env add|deploy|PATCH" "$STATE/calls" 2>/dev/null && [ ! -f "$R/.env.trial" ] || fail "something was changed"; }
P="a hidden password" E="$(at exchange)" L="$T1,$T2"
expect yes "Nothing was changed and nobody was asked" "" "" "$L"; [ ! -f "$STATE/calls" ] || fail "the dry run called somebody"
echo "$LAST" | sed 's/^/    /'
expect no "MAINNET_OPEN" "$P" "$E" "$L" --go
echo 'pub const MAINNET_OPEN: bool = true;' > "$R/mainnet/server/src/config.rs"
expect no "not committed" "$P" "$E" "$L" --go
commit
expect no "has a role in the exchange" "$P" "$E" "$T1,$OPERATOR" --go
expect no "must be addresses" "$P" "$E" anybody --go
expect no "must be addresses" "$P" "$E" "everyone,$T1" --go
(export EXCHANGE_PROJECT=website; expect no "is the project of the website" "$P" "$E" "$L" --go)
(export EXCHANGE_NAME=opening; expect no "The contract comes first" "$P" "$E" "$L" --go)
touch "$STATE/signed-out"; expect no "vercel login" "$P" "$E" "$L" --go; rm "$STATE/signed-out"
expect no "does not open with this password" "wrong" "$E" "$L" --go
(export OPERATOR_KEYSTORE=other; expect no "is not the operator of the exchange" "$P" "$E" "$L" --go)
(export OPERATOR_KEYSTORE=other EXCHANGE_OPERATOR=0x25D469c086f51F4a93815D27f54588bC5CC72096; expect no "Connection pooling" "$P" "postgresql://a:hiddenword@x-pooler.neon.tech/x" "$L" --go) # a new operator is taken
expect no "Connection pooling" "$P" "postgresql://a:hiddenword@ep-x-pooler.us-east-1.aws.neon.tech/x" "$L" --go
expect no "this database cannot be used" "$P" "$(at website)" "$L" --go
expect no "belongs to another exchange" "$P" "$(at foreign)" "$L" --go
untouched
echo '{"id":"prj_x","name":"probex-exchange","link":{"type":"github"}}' > "$STATE/project-probex-exchange"
expect no "connected to a Git repository" "$P" "$E" "$L" --go; untouched
echo '{"id":"prj_website","name":"probex-exchange"}' > "$STATE/project-probex-exchange"
expect no "that is the project of the website" "$P" "$E" "$L" --go; untouched
rm "$STATE/project-probex-exchange"

echo 'EXCHANGE_LOCAL_URL=http://127.0.0.1:8797' > "$R/.env.trial"
expect no "has EXCHANGE_LOCAL_URL" "$P" "$E" "$L" --go
printf 'DATABASE_URL="postgres://site"\nEXCHANGE_URL=https://old.example\nLAST=1' > "$R/.env.trial"
touch "$STATE/no-build"; expect no "Vercel did not finish" "$P" "$E" "$L" --go; rm "$STATE/no-build"
grep -q "Vercel: Error: cargo build failed" <<<"$LAST" || fail "the words of Vercel are missing"
grep -q old.example "$R/.env.trial" || fail "the site was changed before the server ran"
expect yes "Done. The server runs at https://probex-exchange-two.vercel.app" "$P" "$E" "$L" --go
value() { cat "$STATE/env-$1"; }
[ "$(value EXCHANGE_OPERATOR_KEY)" = "$KEY" ] && [ "$(value EXCHANGE_DATABASE_URL)" = "$E" ] && [ "$(value EXCHANGE_ADDRESS)" = "$EXCHANGE" ] && [ "$(value EXCHANGE_FIRST_BLOCK)" = 39067859 ] \
  && [ "$(value EXCHANGE_WALLETS)" = "$L" ] && [ "$(value PORT)" = 10000 ] && [ "$(value EXCHANGE_MARKET_REQUESTS)" = on ] && [ "$(value EXCHANGE_RPC_URL)" = https://rpc.mainnet.arc.io ] || fail "a value is wrong"
for s in OPERATOR_KEY DATABASE_URL SITE_SECRET; do [ "$(cat "$STATE/type-EXCHANGE_$s")" = secret ] || fail "$s is readable on Vercel"; done
FIRST="$(value EXCHANGE_SITE_SECRET)"; [[ "$FIRST" =~ ^[0-9a-f]{64}$ ]] || fail "the site secret"
[ "$(cat "$R/.env.trial")" = "$(printf 'DATABASE_URL="postgres://site"\nLAST=1\nEXCHANGE_URL=https://probex-exchange-two.vercel.app\nEXCHANGE_SITE_SECRET=%s' "$FIRST")" ] || fail "the settings of the site"
[ -z "$(git -C "$R" status --porcelain)" ] || fail "git sees the settings of the site"
echo "    sent: $(tr '\n' ' ' < "$STATE/sent")"
[ "$(sed 's|^\./||' "$STATE/sent" | cut -d/ -f1 | sort -u | tr '\n' ' ')" = ".dockerignore Cargo.lock Cargo.toml Dockerfile core server vercel.json " ] || fail "other files were sent"
expect yes "Project: there already" "$P" "$E" "$L" --go
expect yes "and every wallet may trade" "$P" "$E" everyone --go; [ "$(value EXCHANGE_WALLETS)" = everyone ] || fail "everyone"
grep -q "May trade          EVERYONE" <<<"$LAST" || fail "it does not say that everyone may trade"
expect yes "and 2 wallets may trade" "$P" "$E" "$L" --go
[ "$(value EXCHANGE_SITE_SECRET)" = "$FIRST" ] || fail "the secret changed"
[ "$("${Q[@]}" -d exchange -c "select count(*) from exchange_about" | tr -d '\r')" = 1 ] || fail "the tables"
touch "$STATE/open-door"; expect no "without the secret. Stop it now" "$P" "$E" "$L" --go; rm "$STATE/open-door"
touch "$STATE/broken"; expect no "does not answer (status 500)" "$P" "$E" "$L" --go; rm "$STATE/broken"
touch "$STATE/login"; expect no "Deployment Protection" "$P" "$E" "$L" --go; rm "$STATE/login"
[ "$(cat "$STATE/protection")" = '{"ssoProtection":{"deploymentType":"prod_deployment_urls_and_all_previews"}}' ] || fail "the protection"
# Does the command that is installed here know every option the script uses? Its help needs no account.
if [ -n "$REAL" ]; then
  for c in "api" "project create" "env add" "deploy" "whoami"; do
    { "$REAL" $c --help; "$REAL" --help; } > "$WORK/help" 2>&1 </dev/null || true
    for option in $(grep "^$c" "$STATE/calls" | grep -oE ' --?[A-Za-z][a-z-]*' | sort -u); do grep -qE -- "(^|[ ,])$option([ ,]|$)" "$WORK/help" || fail "vercel $c does not know $option"; done
  done
  echo "ok: every option is known to $("$REAL" --version 2>/dev/null </dev/null | tail -1)"
fi
grep -v "^curl\|^whoami" "$STATE/calls" | grep -v -- "--scope team_owner" && fail "a call without the account"
grep -v "^curl\|^whoami" "$STATE/calls" | grep -v "probex-exchange\|/v9/projects/prj_new" && fail "a call for another project"
echo "HOST PRACTICE PASSED"
