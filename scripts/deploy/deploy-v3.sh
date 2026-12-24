#!/usr/bin/env bash
# Deploy Probex V3 to Arc (mainnet plan PR 11). No secrets here; every address and limit comes from the environment.
#   bash scripts/deploy/deploy-v3.sh testnet|mainnet               dry run (default): sends nothing, writes
#                                                                   deployments/dry-run/arc-<chain>-v3.json
#   bash scripts/deploy/deploy-v3.sh testnet|mainnet --broadcast   signs with the keystore and sends, one at a time
#   bash scripts/deploy/deploy-v3.sh testnet|mainnet --resume      continues a broadcast that stopped halfway
#   bash scripts/deploy/deploy-v3.sh testnet|mainnet --check       compares the chain with the manifest; sends nothing
# The keystore comes from: cast wallet import probex-deployer --interactive (PROBEX_KEYSTORE overrides the name).
# Mainnet broadcast also needs GIT_COMMIT set to the audited commit, checked out with no local contract changes.
# Ask the owner before any mainnet broadcast.
set -euo pipefail
cd "$(dirname "$0")/../.."

case "${1:-}" in
  mainnet) export EXPECTED_CHAIN_ID=5042; RPC="${ARC_MAINNET_RPC_URL:-https://rpc.mainnet.arc.io}" ;;
  testnet) export EXPECTED_CHAIN_ID=5042002; RPC="${ARC_TESTNET_RPC_URL:-https://rpc.testnet.arc.io}" ;;
  *) echo "usage: bash scripts/deploy/deploy-v3.sh testnet|mainnet [--broadcast|--resume|--check]" >&2; exit 2 ;;
esac
MODE="${2:-}"
case "$MODE" in ""|--broadcast|--resume|--check) ;; *) echo "STOP: unknown option $MODE" >&2; exit 2 ;; esac
export FOUNDRY_PROFILE=arc
export USDC_ADDRESS=0x3600000000000000000000000000000000000000

required=(
  DEPLOYER_ADDRESS PROTOCOL_ADMIN MARKET_CREATOR RESOLUTION_OPERATOR PAUSE_GUARDIAN PROTOCOL_TREASURY
  SETTLEMENT_PROPOSER SETTLEMENT_ARBITER
  HARD_MAX_MARKET_COLLATERAL HARD_MAX_PROTOCOL_COLLATERAL HARD_MAX_INITIAL_LIQUIDITY
  MAX_MARKET_COLLATERAL MAX_PROTOCOL_COLLATERAL MAX_INITIAL_LIQUIDITY
  CATEGORY_METADATA_BASE_URI PROTOCOL_FEE_BPS LP_FEE_BPS ORACLE_IDENTIFIER
  ORACLE_MIN_LIVENESS ORACLE_MAX_LIVENESS ORACLE_MIN_BOND ORACLE_RULES_HASH ORACLE_RULES_URI
  EVENT_ORACLE_RULES_HASH EVENT_ORACLE_RULES_URI
)
missing=()
for name in "${required[@]}"; do [ -n "${!name:-}" ] || missing+=("$name"); done
if [ ${#missing[@]} -gt 0 ]; then echo "STOP: not set: ${missing[*]}" >&2; exit 1; fi

[ "$(cast chain-id --rpc-url "$RPC")" = "$EXPECTED_CHAIN_ID" ] || { echo "STOP: RPC is not Arc $1" >&2; exit 1; }

SCRIPT=script/DeployProbexV3.s.sol
MANIFEST="deployments/arc-$EXPECTED_CHAIN_ID-v3.json"

if [ "$MODE" = "--check" ]; then
  exec forge script "$SCRIPT" --sig "check(string)" "$MANIFEST" --rpc-url "$RPC" --sender "$DEPLOYER_ADDRESS"
fi

# The policies store the hash of each rules document for good, so the document must be live and be the right one.
check_rules() { # name, url, expected hash
  local file hash
  file="$(mktemp)"
  curl -fsSL --max-time 20 "$2" -o "$file" || { rm -f "$file"; echo "$1 is not reachable at $2"; return 1; }
  hash="$(cast keccak "0x$(od -An -v -tx1 "$file" | tr -d ' \n')")"
  if [ "$EXPECTED_CHAIN_ID" = 5042 ] && grep -qi "testnet only" "$file"; then
    rm -f "$file"; echo "$1 says it is for testnet only"; return 1
  fi
  rm -f "$file"
  [ "$hash" = "$3" ] || { echo "$1 has hash $hash, not $3"; return 1; }
}
problems=()
p="$(check_rules ORACLE_RULES_URI "$ORACLE_RULES_URI" "$ORACLE_RULES_HASH")" || problems+=("$p")
p="$(check_rules EVENT_ORACLE_RULES_URI "$EVENT_ORACLE_RULES_URI" "$EVENT_ORACLE_RULES_HASH")" || problems+=("$p")
if [ ${#problems[@]} -gt 0 ]; then
  if [ -n "$MODE" ]; then printf 'STOP: %s\n' "${problems[@]}" >&2; exit 1; fi
  printf 'NOTE, a broadcast would stop here: %s\n' "${problems[@]}" >&2
fi

if [ -z "$MODE" ]; then
  exec forge script "$SCRIPT" --rpc-url "$RPC" --sender "$DEPLOYER_ADDRESS"
fi

if [ "$1" = "mainnet" ]; then
  [ "${GIT_COMMIT:-}" = "$(git rev-parse HEAD)" ] || { echo "STOP: GIT_COMMIT must be the checked-out audited commit" >&2; exit 1; }
  git diff --quiet HEAD -- src/contracts/v3 script foundry.toml lib || { echo "STOP: local contract changes" >&2; exit 1; }
  # A library that was never checked out, or is at another commit, starts with - or + here.
  if git submodule status lib/forge-std lib/openzeppelin-contracts | grep -q '^[^ ]'; then
    echo "STOP: run git submodule update --init, so the libraries are the pinned ones" >&2; exit 1
  fi
fi

send=(forge script "$SCRIPT" --rpc-url "$RPC" --account "${PROBEX_KEYSTORE:-probex-deployer}" --sender "$DEPLOYER_ADDRESS"
  --broadcast --slow)
[ "$MODE" = "--broadcast" ] || send+=(--resume)
# The script writes the manifest during its simulation, before the transactions are sent.
if ! "${send[@]}"; then
  echo "STOP: the broadcast did not finish. $MANIFEST may list contracts that do not exist yet. Do not commit it." >&2
  echo "To continue where it stopped, run this again with --resume and the same settings. To start over instead, delete" >&2
  echo "$MANIFEST first; what was already deployed is then left unused." >&2
  exit 1
fi
echo "Sent. Now compare the chain with the manifest: bash scripts/deploy/deploy-v3.sh $1 --check"
