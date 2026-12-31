#!/usr/bin/env bash
# Puts the exchange server on Vercel, in a project of its own, together with its database. docs/mainnet/exchange-runbook.md
#   bash scripts/deploy/exchange-host.sh <trading wallet,trading wallet,...>          shows what it would do and changes nothing
#   bash scripts/deploy/exchange-host.sh <trading wallet,trading wallet,...> --go     asks for two things and does it
# The one word `everyone` instead of the wallets lets every wallet trade. That is a decision of the owner, never a default.
# With --go you type the password of the operator wallet and paste the address of the new, empty Neon database. Both stay hidden.
# The operator's key goes from its encrypted file straight into Vercel as a Secret. It is not shown, not stored here and never an
# argument of a program. Running it again is safe: it finds what is there and sets everything anew.
# It needs the Vercel command, signed in, and deployments/arc-5042-exchange-<name>.json (EXCHANGE_NAME, trial if not set).
# The code is sent from this computer, from the last commit. The project has no connection to GitHub, so no push ever builds it.
# It never touches the project of the website: every command names the project of the exchange.
set -euo pipefail
cd "$(dirname "$0")/../.."
PROJECT="${EXCHANGE_PROJECT:-probex-exchange}"
SITE="${SITE_SETTINGS:-.env.trial}"
RPC="${ARC_MAINNET_RPC_URL:-https://rpc.mainnet.arc.io}"
KEYSTORE="${OPERATOR_KEYSTORE:-probex-operator}" # after a change of the operator: its new file, and EXCHANGE_OPERATOR its address
RECORD="deployments/arc-5042-exchange-${EXCHANGE_NAME:-trial}.json"

stop() { echo "STOP: $*" >&2; exit 1; }
GO=""; WALLETS=""
for a in "$@"; do case "$a" in --go) GO=yes ;; -*) stop "unknown option $a" ;; *) [ -z "$WALLETS" ] || stop "name the wallets as one word, with commas and without spaces"; WALLETS="$a" ;; esac; done
[ -n "$WALLETS" ] || { echo "usage: bash scripts/deploy/exchange-host.sh <trading wallet,trading wallet,...> [--go]" >&2; exit 2; }
for tool in git tar node cast curl vercel; do command -v "$tool" >/dev/null || stop "$tool is not installed"; done

# ---------------------------------------------------------------- what is known without asking

[ -f "$RECORD" ] || stop "there is no $RECORD. The contract comes first: scripts/deploy/deploy-exchange.sh"
facts="$(node -e '
const fs = require("fs"); const [record, wallets, main] = process.argv.slice(1);
const r = JSON.parse(fs.readFileSync(record, "utf8")); const a = /^0x[0-9a-fA-F]{40}$/;
const bad = (why) => { console.log("bad " + why); process.exit(); };
if (r.chainId !== 5042 || !a.test(r.exchange) || !(r.firstBlock > 0) || !a.test(r.wallets?.operator)) bad("the record of the exchange is not complete");
const list = wallets === "everyone" ? [] : wallets.split(",");
if (!list.every((w) => a.test(w))) bad("the trading wallets must be addresses with commas between them");
const low = list.map((w) => w.toLowerCase());
if (new Set(low).size !== low.length) bad("a trading wallet is there twice");
const roles = Object.values(r.wallets).map((w) => w.toLowerCase());
if (low.some((w) => roles.includes(w))) bad("a trading wallet has a role in the exchange. Use another one");
if (low.some((w) => ["0x93c55fdc841835fb61b944c6970f334ad4a2a5d6", "0xa53ad24909d9e5f4ee015b90eaa0fba5c0b9a9a5"].includes(w))) bad("a compromised wallet is on the list");
// The website: its projects by name and number, and the team they belong to.
const website = []; let team = "";
for (const f of [".vercel/repo.json", ".vercel/project.json"]) {
  if (!fs.existsSync(`${main}/${f}`)) continue;
  const v = JSON.parse(fs.readFileSync(`${main}/${f}`, "utf8"));
  for (const p of v.projects ?? [v]) { website.push(p.id ?? p.projectId, p.name ?? p.projectName); team ||= p.orgId ?? ""; }
}
if (!team) bad("this folder is not connected to the website on Vercel, so the right account is not known");
console.log(["ok", r.exchange, r.firstBlock, r.wallets.operator, team, website.filter(Boolean).join(" ")].join("\n"));
' "$RECORD" "$WALLETS" "$(cd "$(git rev-parse --git-common-dir)/.." && pwd -W 2>/dev/null || pwd)" | tr -d '\r')"
[[ "$facts" == ok* ]] || stop "${facts#bad }"
{ read -r _; read -r EXCHANGE; read -r BLOCK; read -r OPERATOR; read -r TEAM; read -r WEBSITE; } <<<"$facts"
OPERATOR="${EXCHANGE_OPERATOR:-$OPERATOR}"
[[ "$OPERATOR" =~ ^0x[0-9a-fA-F]{40}$ ]] || stop "EXCHANGE_OPERATOR is not an address"
[[ "$PROJECT" =~ ^[a-z][a-z0-9-]{3,50}$ ]] || stop "the name of the project may have small letters, numbers and -"
for w in $WEBSITE; do [ "$PROJECT" != "$w" ] || stop "$PROJECT is the project of the website"; done
[ ! -f "$SITE" ] || ! grep -qE '^[[:space:]]*(export[[:space:]]+)?EXCHANGE_LOCAL_URL[[:space:]]*=[[:space:]]*[^[:space:]]' "$SITE" || stop "$SITE has EXCHANGE_LOCAL_URL. With it the site shows a private chain and not this server. Take the line out first"
git check-ignore -q "$SITE" || stop "git does not ignore $SITE, so the secret must not go there"

COMMIT="$(git rev-parse HEAD)"
[ -z "$(git status --porcelain -- mainnet)" ] || stop "the folder mainnet has changes that are not committed"
# Not `grep -q`: it ends early, and git then reports a broken pipe.
git show HEAD:mainnet/server/src/config.rs | grep "^pub const MAINNET_OPEN: bool = true;" >/dev/null || closed="the server of this commit is closed for Arc mainnet (MAINNET_OPEN in mainnet/server/src/config.rs)"
git show HEAD:src/lib/networks.ts | grep -i "^export const MAINNET_EXCHANGE.*$EXCHANGE" >/dev/null || other="the site of this commit does not name this exchange (MAINNET_EXCHANGE in src/lib/networks.ts)"

# Git Bash on Windows would turn the path /v9/... of a question to Vercel into a folder of this computer.
export MSYS2_ARG_CONV_EXCL=/v9/
v() { vercel "$@" --scope "$TEAM" --cwd "$COPY" --non-interactive </dev/null; }
COPY="$(mktemp -d)"; SAID="$(mktemp)" # what Vercel said last; no secret is ever in these calls
trap 'rm -rf "$COPY" "$SAID"' EXIT
vercel_stop() { sed 's/^/  Vercel: /' "$SAID" | grep -v '^  Vercel: *$' | tail -12 >&2; stop "$*"; }
git -c core.autocrlf=false archive HEAD:mainnet Cargo.toml Cargo.lock Dockerfile .dockerignore vercel.json core server | tar -x -C "$COPY"

echo "THE EXCHANGE SERVER ON VERCEL"
echo "  Project            $PROJECT. The website's stays untouched: $(sed -E 's/prj_[A-Za-z0-9]+ ?//g' <<<"$WEBSITE")"
echo "  Code               the folder mainnet of commit ${COMMIT:0:12}, sent from this computer"
echo "  Exchange           $EXCHANGE, made in block $BLOCK"
echo "  May trade          $([ "$WALLETS" = everyone ] && echo "EVERYONE, every wallet on Arc" || echo "${WALLETS//,/, }")"
echo "  Operator           $OPERATOR, key from the encrypted file $KEYSTORE"
echo "  Database           you paste its address. Empty: the tables are made. Used by this exchange: it stays"
echo "  Site secret        made here, for the server and for $SITE"
echo "  Arc node           $(sed -E 's|^(https?://[^/]+).*|\1|' <<<"$RPC")"
[ -z "${closed:-}" ] || echo "NOTE: $closed. With --go this stops."
[ -z "${other:-}" ] || echo "NOTE: $other."
if [ -z "$GO" ]; then echo; echo "Nothing was changed and nobody was asked. To do it: the same command with --go"; exit 0; fi
[ -z "${closed:-}" ] || stop "$closed"

# ---------------------------------------------------------------- everything that can go wrong before the first change

vercel whoami --non-interactive >/dev/null 2>&1 </dev/null || stop "the Vercel command is not signed in. Run: vercel login"
echo
read -rs -p "Password of the operator wallet: " PASSWORD || true; echo
KEY="$(CAST_UNSAFE_PASSWORD="$PASSWORD" cast wallet decrypt-keystore "$KEYSTORE" ${KEYSTORE_DIR:+--keystore-dir "$KEYSTORE_DIR"} 2>/dev/null </dev/null | grep -oE '0x[0-9a-fA-F]{64}' | head -1)" || true
unset PASSWORD
[ -n "$KEY" ] || stop "the file $KEYSTORE does not open with this password. Nothing was changed"
# The address of this key. Only the public half of it is ever an argument of a program.
PUBLIC="$(KEY="$KEY" node -e 'const c = require("crypto").createECDH("secp256k1"); c.setPrivateKey(process.env.KEY.slice(2), "hex"); process.stdout.write("0x" + c.getPublicKey("hex").slice(2))')"
HASH="$(cast keccak "$PUBLIC")"
[ "0x${HASH: -40}" = "$(tr 'A-F' 'a-f' <<<"$OPERATOR")" ] || stop "the key in $KEYSTORE is not the operator of the exchange. Nothing was changed"

read -rs -p "Address of the new Neon database (postgresql://...): " DATABASE || true; echo
database() { printf '%s\n%s\n' "$DATABASE" "$2" | bash scripts/deploy/exchange-database.sh "$1" 2>&1; }
if ! told="$(database check "")"; then
  grep -q "Found: none" <<<"$told" || { echo "$told" | grep STOP >&2; stop "this database cannot be used. Nothing was changed"; }
  told="$(database apply YES)" || { echo "$told" | grep STOP >&2; stop "the tables were not made"; }
  told="$(database check "")" || { echo "$told" | grep STOP >&2; stop "the tables are not right"; }
fi
owner="$(grep -oE 'used by the exchange 0x[0-9a-f]{40}' <<<"$told" | grep -oE '0x[0-9a-f]{40}')" || true
[ -z "$owner" ] || [ "$owner" = "$(tr 'A-F' 'a-f' <<<"$EXCHANGE")" ] || stop "this database belongs to another exchange: $owner"
echo "Database: ready."

# ---------------------------------------------------------------- the project

look() { v api "$1" 2>/dev/null; }
json() { node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{let o;try{o=JSON.parse(s)}catch{process.exit(1)}const x=new Function("o","return "+process.argv[1])(o);console.log(x??"")})' "$1" | tr -d '\r'; }
if ! found="$(look "/v9/projects/$PROJECT")" || [ -z "$(json 'o.id' <<<"$found")" ]; then
  v project create "$PROJECT" >"$SAID" 2>&1 || vercel_stop "the project $PROJECT was not made"
  found="$(look "/v9/projects/$PROJECT")" || stop "the project $PROJECT cannot be read"
  echo "Project: made."
else echo "Project: there already."; fi
ID="$(json 'o.id' <<<"$found")"
[ -n "$ID" ] && [ "$(json 'o.name' <<<"$found")" = "$PROJECT" ] || stop "Vercel answered with another project"
for w in $WEBSITE; do [ "$ID" != "$w" ] || stop "that is the project of the website"; done
[ -z "$(json 'o.link ? "yes" : ""' <<<"$found")" ] || stop "$PROJECT is connected to a Git repository. It must be a project of its own without one"
[[ "$(json 'o.framework ?? "none"' <<<"$found")" =~ ^(none|container)$ ]] || stop "$PROJECT holds something else already"
# Every address except the one of the running version asks for a Vercel login. That one must be open for our site, and has the secret.
printf '%s' '{"ssoProtection":{"deploymentType":"prod_deployment_urls_and_all_previews"}}' \
  | vercel api "/v9/projects/$ID" -X PATCH --input - --scope "$TEAM" --cwd "$COPY" --non-interactive >"$SAID" 2>&1 || vercel_stop "the protection of $PROJECT was not set"

# The same secret again when this site has one for this server.
SECRET="$([ -f "$SITE" ] && sed -n 's/^EXCHANGE_SITE_SECRET=\([0-9a-f]\{64\}\)[[:space:]]*$/\1/p' "$SITE" | tail -1 || true)"
[ -n "$SECRET" ] || SECRET="$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))')"
set_value() { # config|secret, name, value: the value goes in through stdin
  printf '%s' "$3" | vercel env add "$2" --environment production --type "$1" --force --yes --project "$PROJECT" --scope "$TEAM" --cwd "$COPY" --non-interactive >/dev/null 2>&1 \
    || stop "$2 was not set. Run this again"
  echo "  $2"
}
echo "Settings, only for production:"
set_value config PORT 10000
set_value config EXCHANGE_ADDRESS "$EXCHANGE"
set_value config EXCHANGE_FIRST_BLOCK "$BLOCK"
set_value config EXCHANGE_WALLETS "$WALLETS"
set_value config EXCHANGE_MARKET_REQUESTS on
set_value secret EXCHANGE_RPC_URL "$RPC"
set_value secret EXCHANGE_DATABASE_URL "$DATABASE"
set_value secret EXCHANGE_SITE_SECRET "$SECRET"
set_value secret EXCHANGE_OPERATOR_KEY "$KEY"
unset KEY DATABASE

# ---------------------------------------------------------------- the server, and a look at it

echo "Building and starting it. The first time can take 10 minutes or more."
v deploy --prod --yes --project "$PROJECT" >"$SAID" 2>&1 || vercel_stop "Vercel did not finish. More about the build: vercel logs --project $PROJECT, or the project on vercel.com. Then run this again"
HOST="$(look "/v9/projects/$ID/domains" | json '(o.domains ?? []).filter((d) => d.name.endsWith(".vercel.app") && !d.redirect && !d.gitBranch).map((d) => d.name)[0]')" || true
[[ "$HOST" =~ ^[a-z0-9-]+\.vercel\.app$ ]] || stop "the address of the server is not known. Look at the project on vercel.com, Domains"
URL="https://$HOST"

SITE="$SITE" URL="$URL" SECRET="$SECRET" node -e '
const fs = require("fs"); const { SITE, URL: url, SECRET } = process.env;
const old = fs.existsSync(SITE) ? fs.readFileSync(SITE, "utf8") : "";
const rest = old.split(/\r?\n/).filter((l) => !/^\s*(export\s+)?EXCHANGE_(URL|SITE_SECRET)\s*=/.test(l)).join("\n").replace(/\n+$/, "");
fs.writeFileSync(SITE + ".new", `${rest}${rest ? "\n" : ""}EXCHANGE_URL=${url}\nEXCHANGE_SITE_SECRET=${SECRET}\n`, { mode: 0o600 });
fs.renameSync(SITE + ".new", SITE);'
echo "Site: EXCHANGE_URL and EXCHANGE_SITE_SECRET are in $SITE. The rest of the file is as it was."

ask() { # with or without the secret; prints the status and the body
  { [ "$1" = no ] || printf 'header = "Authorization: Bearer %s"\n' "$SECRET"; } | curl -sS -m 30 -w '\n%{http_code}' -K - "$URL/v1/health" 2>/dev/null || true
}
for try in 1 2 3 4 5 6; do
  shut="$(ask no)"; open="$(ask yes)"
  [ "$(tail -1 <<<"$open")" = 200 ] && break
  [ "$try" = 6 ] || sleep "${PAUSE:-5}"
done
if [ "$(tail -1 <<<"$open")" != 200 ] && grep -qi "<html" <<<"$open"; then
  stop "Vercel answers with a page of its own instead of the server (status $(tail -1 <<<"$open")). If it asks for a login: vercel.com, $PROJECT, Settings, Deployment Protection. The settings are done, so run this again afterwards"
fi
[ "$(tail -1 <<<"$open")" = 200 ] || stop "the server does not answer (status $(tail -1 <<<"$open")). Its log says why: vercel logs --project $PROJECT. The settings are done, so repair the cause and run this again"
[ "$(tail -1 <<<"$shut")" = 401 ] && grep -q unauthorized <<<"$shut" || stop "the server answers somebody without the secret. Stop it now: vercel project pause $PROJECT"
count="$(tr ',' '\n' <<<"$WALLETS" | wc -l | tr -d ' ')"; [ "$WALLETS" != everyone ] || count=null
wrong="$(sed '$d' <<<"$open" | json "o.chainId !== 5042 ? 'chain' : o.exchange.toLowerCase() !== '$EXCHANGE'.toLowerCase() ? 'exchange' : o.operator.toLowerCase() !== '$OPERATOR'.toLowerCase() ? 'operator' : o.tradingWallets !== $count ? 'list of wallets' : ''")" || wrong="answer"
[ -z "$wrong" ] || stop "the server runs with another $wrong than expected. Stop it: vercel project pause $PROJECT"
echo
echo "Done. The server runs at $URL"
echo "  It is on Arc mainnet, serves this exchange, sends with the operator wallet, and $([ "$count" = null ] && echo "every wallet" || echo "$count wallets") may trade."
echo "  Without the secret it answers nobody."
echo "  To stop it: vercel project pause $PROJECT        to go on: vercel project resume $PROJECT"
