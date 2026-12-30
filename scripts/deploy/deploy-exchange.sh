#!/usr/bin/env bash
# Puts the Probex exchange on Arc mainnet. Steps and explanations: docs/mainnet/exchange-runbook.md
#   bash scripts/deploy/deploy-exchange.sh                 dry run: checks everything, shows it in words, sends nothing
#   bash scripts/deploy/deploy-exchange.sh --send          the same, then asks once, then sends one transaction
#   bash scripts/deploy/deploy-exchange.sh --check [tx]    reads the exchange back from Arc and compares it with the settings
# Settings: .env.exchange (EXCHANGE_SETTINGS names another file), made from mainnet/deploy/exchange.env.example. Only
# addresses and limits. The key stays in the encrypted keystore made with: cast wallet import probex-deployer --interactive
# (PROBEX_KEYSTORE names another one), and forge asks for its password itself.
# ARC_MAINNET_RPC_URL names another node. With a node on this computer it is a practice run: nothing is written where a real
# record would be.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$(pwd)"
CHAIN=5042
LOG=broadcast/DeployProbexExchange.s.sol/$CHAIN

stop() { echo "STOP: $*" >&2; exit 1; }
MODE="${1:-}"
case "$MODE" in ""|--send|--check) ;; *) echo "usage: bash scripts/deploy/deploy-exchange.sh [--send | --check [transaction]]" >&2; exit 2 ;; esac
for tool in git tar node forge cast; do command -v "$tool" >/dev/null || stop "$tool is not installed"; done

# ---------------------------------------------------------------- settings: names we know, never a key

SETTINGS="${EXCHANGE_SETTINGS:-.env.exchange}"
[ -f "$SETTINGS" ] || stop "there is no $SETTINGS. Copy mainnet/deploy/exchange.env.example to it and fill it in"
wallets=(DEPLOYER_ADDRESS ADMIN_SAFE ARBITER_SAFE PROPOSER_WALLET PAUSER_WALLET OPERATOR_WALLET TREASURY)
limits=(LIMIT_ORDER_USDC LIMIT_MARKET_USDC LIMIT_TOTAL_USDC PERMANENT_ORDER_USDC PERMANENT_MARKET_USDC PERMANENT_TOTAL_USDC)
names=(EXCHANGE_NAME EXCHANGE_REVIEWED_COMMIT "${wallets[@]}" "${limits[@]}")
for name in "${names[@]}"; do unset "$name"; done
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
  name="${line%%=*}"; value="${line#*=}"
  [[ " ${names[*]} " == *" $name "* ]] || stop "$SETTINGS has a line that does not belong there. Only the names of the example file"
  if [[ "$value" =~ ^[[:space:]]*(0x)?[0-9a-fA-F]{64}[[:space:]]*$ ]]; then
    stop "$name looks like a private key. Take it out of the file. If it is one, never use that wallet again"
  fi
  export "$name=$value"
done < "$SETTINGS"
missing=()
for name in "${names[@]}"; do [ -n "${!name:-}" ] || missing+=("$name"); done
[ ${#missing[@]} -eq 0 ] || stop "not filled in: ${missing[*]}"
for name in "${wallets[@]}"; do
  [[ "${!name}" =~ ^0x[0-9a-fA-F]{40}$ ]] || stop "$name is not an address"
done
[[ "$EXCHANGE_NAME" =~ ^[a-z]{3,20}$ ]] || stop "EXCHANGE_NAME must be one word in small letters, such as trial"
for name in "${limits[@]}"; do [[ "${!name}" =~ ^[1-9][0-9]*$ ]] || stop "$name must be whole USDC, such as 50"; done
export USDC_ADDRESS=0x3600000000000000000000000000000000000000

# ---------------------------------------------------------------- the network

RPC="${ARC_MAINNET_RPC_URL:-https://rpc.mainnet.arc.io}"
OUT=deployments
[[ "$RPC" =~ ^https?://(127\.0\.0\.1|localhost)(:|/|$) ]] && OUT=deployments/dry-run
[ "$(cast chain-id --rpc-url "$RPC" 2>/dev/null)" = "$CHAIN" ] || stop "the node does not answer as Arc mainnet (chain $CHAIN)"
[ "$OUT" = deployments ] || echo "PRACTICE on this computer. Nothing here is real."
# Every exchange has a name and a record of its own, so a later one does not touch the record of an earlier one.
RECORD="$OUT/arc-$CHAIN-exchange-$EXCHANGE_NAME.json"

# ---------------------------------------------------------------- the code: the reviewed contract, from a clean copy

EXCHANGE_COMMIT="$(git rev-parse HEAD)"; export EXCHANGE_COMMIT
code=(src/contracts/exchange lib/openzeppelin-contracts foundry.toml)
[[ "$EXCHANGE_REVIEWED_COMMIT" =~ ^[0-9a-f]{40}$ ]] && git cat-file -e "$EXCHANGE_REVIEWED_COMMIT^{commit}" 2>/dev/null \
  || stop "EXCHANGE_REVIEWED_COMMIT is not a commit of this repository (40 characters)"
for path in "${code[@]}"; do
  [ "$(git rev-parse "$EXCHANGE_REVIEWED_COMMIT:$path" 2>/dev/null)" = "$(git rev-parse "HEAD:$path")" ] \
    || stop "$path is not the reviewed one: it changed since $EXCHANGE_REVIEWED_COMMIT"
done
[ -z "$(git status --porcelain -- "${code[@]}" script/DeployProbexExchange.s.sol scripts/deploy/deploy-exchange.sh)" ] \
  || stop "the contract or a deployment script has changes that are not committed"

# The copy has no local files and no Windows line ends, so anybody who builds this commit gets the same code.
COPY="$(mktemp -d)"
keep=""
trap '[ -n "$keep" ] || rm -rf "$COPY"' EXIT
git -c core.autocrlf=false archive HEAD foundry.toml script/DeployProbexExchange.s.sol src/contracts/exchange | tar -x -C "$COPY"
for lib in forge-std:src openzeppelin-contracts:contracts; do
  name="lib/${lib%%:*}"; pinned="$(git rev-parse "HEAD:$name")"
  git -C "$name" cat-file -e "$pinned^{commit}" 2>/dev/null || stop "$name is missing. Run: git submodule update --init"
  mkdir -p "$COPY/$name"
  git -C "$name" -c core.autocrlf=false archive "$pinned" "${lib##*:}" | tar -x -C "$COPY/$name"
done
mkdir -p "$COPY/deployments"
cd "$COPY"
export FOUNDRY_PROFILE=arc
script=(forge script script/DeployProbexExchange.s.sol --rpc-url "$RPC" --sender "$DEPLOYER_ADDRESS")

# ---------------------------------------------------------------- reading back

field() { node -e 'const v = process.argv[2].split(".").reduce((o, k) => o?.[k], JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))); console.log(v ?? "")' "$1" "$2"; }

read_back() { # transaction
  [[ "$1" =~ ^0x[0-9a-fA-F]{64}$ ]] || stop "that is not a transaction"
  cast receipt "$1" --async --json --rpc-url "$RPC" > receipt.json 2>/dev/null || stop "Arc does not know the transaction $1"
  [ "$(field receipt.json status)" = 0x1 ] || stop "the transaction $1 failed on Arc. No exchange was made"
  [ "$(cast to-check-sum-address "$(field receipt.json from)")" = "$DEPLOYER_ADDRESS" ] || stop "the transaction $1 is from another wallet"
  local exchange block
  exchange="$(field receipt.json contractAddress)"
  [ -n "$exchange" ] || stop "the transaction $1 made no contract"
  exchange="$(cast to-check-sum-address "$exchange")"
  block="$(cast to-dec "$(field receipt.json blockNumber)")"
  cast tx "$1" input --rpc-url "$RPC" > deployments/input.txt
  "${script[@]}" --sig "confirm(address,uint256,bytes32,string,string)" "$exchange" "$block" "$1" deployments/input.txt deployments/record.json > check.txt 2>&1 \
    || { grep -E "Error|revert" check.txt | tail -3 >&2; stop "the exchange at $exchange differs from the settings: see the line above. If it was only just made, do not use it"; }
  grep -E "^  (Read back|The deploying)" check.txt
  mkdir -p "$ROOT/$OUT"
  if [ ! -f "$ROOT/$RECORD" ]; then
    # What the explorer asks for to show the source.
    forge verify-contract --show-standard-json-input "$exchange" src/contracts/exchange/ProbexExchange.sol:ProbexExchange \
      > "$ROOT/${RECORD%.json}.source.json" 2>/dev/null
    cp deployments/record.json "$ROOT/$RECORD"
    echo "  Record: $RECORD and ${RECORD%.json}.source.json"
  fi
  echo "  Exchange:    $exchange"
  echo "  First block: $block"
}

if [ "$MODE" = --check ]; then
  transaction="${2:-}"
  if [ -z "$transaction" ]; then
    [ -f "$ROOT/$RECORD" ] || stop "there is no record yet. Name the transaction: --check 0x..."
    transaction="$(field "$ROOT/$RECORD" transaction)"
  fi
  read_back "$transaction"
  exit 0
fi

# ---------------------------------------------------------------- dry run, always

[ ! -f "$ROOT/$RECORD" ] || stop "there is an exchange with this name already: $RECORD"
# Two open exchanges would split the markets, and a wrong name in the settings must not make a second one.
open=""
for earlier in "$ROOT/$OUT/arc-$CHAIN-exchange-"*.json; do
  case "$earlier" in *.source.json) continue ;; esac
  [ -f "$earlier" ] || continue
  [ "$(cast call "$(field "$earlier" exchange)" "paused()(bool)" --rpc-url "$RPC" 2>/dev/null)" = true ] || open="$open $(field "$earlier" name)"
done
[ -z "$open" ] || [ "$MODE" != --send ] || stop "an earlier exchange is not paused:$open. Pause it first. Nothing was sent"
PRICE="$(cast gas-price --rpc-url "$RPC")"
MOST=$((PRICE * 2))
"${script[@]}" --with-gas-price "$MOST" > dry.txt 2>&1 || { grep -E "Error|revert" dry.txt | tail -3 >&2; stop "the dry run refused these settings. Nothing was sent"; }
sed -n '/^  THE EXCHANGE/,/^## \|^=====\|^Script ran\|^SIMULATION/p' dry.txt | grep -E "^  " || stop "the dry run gave no answer"
GAS="$(cast to-dec "$(field $LOG/dry-run/run-latest.json transactions.0.transaction.gas)")"
[ "$GAS" -le 16777216 ] || stop "it needs more gas than Arc allows in one transaction"
usdc() { node -e 'console.log((Number(BigInt(process.argv[1]) / 10n ** 12n) / 1e6).toFixed(4))' "$1"; }
NEED=$((GAS * MOST))
HAS="$(cast balance "$DEPLOYER_ADDRESS" --rpc-url "$RPC")"
echo "  COST"
echo "  Expected           about $(usdc $((GAS * 10 / 13 * PRICE))) USDC"
echo "  At most            $(usdc $NEED) USDC"
echo "  In the wallet      $(usdc "$HAS") USDC"
echo "  Commit             $EXCHANGE_COMMIT"
echo
[ -z "$open" ] || echo "NOTE: an earlier exchange is not paused:$open. Pause it before you send this."
enough="$(node -e 'console.log(BigInt(process.argv[1]) >= BigInt(process.argv[2]) ? "yes" : "")' "$HAS" "$NEED")"
if [ "$MODE" != --send ]; then
  [ -n "$enough" ] || echo "NOTE: the deploying wallet has too little USDC for this."
  echo "Dry run. Nothing was sent. To do it: the same command with --send"
  exit 0
fi
[ -n "$enough" ] || stop "the deploying wallet has too little USDC for this. Nothing was sent"

# ---------------------------------------------------------------- one question, one transaction

[ "$OUT" = deployments ] && echo "This puts the exchange on Arc mainnet. It cannot be changed or taken back."
read -r -p "Read everything above. Type DEPLOY to go on: " answer || true
[ "$answer" = DEPLOY ] || stop "you did not type DEPLOY. Nothing was sent"
echo "Now the password of the keystore. Nothing shows while you type."
sent=yes
"${script[@]}" --with-gas-price "$MOST" --account "${PROBEX_KEYSTORE:-probex-deployer}" --broadcast || sent=""
transaction="$(field $LOG/run-latest.json transactions.0.hash 2>/dev/null || true)"
if [ -z "$sent" ]; then
  [ -n "$transaction" ] || stop "forge stopped and named no transaction. Look at the deploying wallet on the explorer before you try again"
  keep=yes
  stop "forge did not finish. The transaction may be on Arc. Do not send again. First: bash scripts/deploy/deploy-exchange.sh --check $transaction"
fi
echo
echo "Sent: $transaction"
read_back "$transaction"
