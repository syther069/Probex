#!/usr/bin/env bash
# Deploy Probex V3 to Arc (mainnet plan PR 11). No secrets here; every address and limit comes from the environment.
#   bash scripts/deploy/deploy-v3.sh testnet|mainnet               dry run (default): sends nothing, writes
#                                                                   deployments/dry-run/arc-<chain>-v3.json
#   bash scripts/deploy/deploy-v3.sh testnet|mainnet --broadcast   signs with the keystore and sends
# The keystore comes from: cast wallet import probex-deployer --interactive (PROBEX_KEYSTORE overrides the name).
# Mainnet broadcast also needs GIT_COMMIT set to the audited commit, checked out with no local contract changes.
# Ask the owner before any mainnet broadcast.
set -euo pipefail
cd "$(dirname "$0")/../.."

case "${1:-}" in
  mainnet) export EXPECTED_CHAIN_ID=5042; RPC="${ARC_MAINNET_RPC_URL:-https://rpc.mainnet.arc.io}" ;;
  testnet) export EXPECTED_CHAIN_ID=5042002; RPC="${ARC_TESTNET_RPC_URL:-https://rpc.testnet.arc.io}" ;;
  *) echo "usage: bash scripts/deploy/deploy-v3.sh testnet|mainnet [--broadcast]" >&2; exit 2 ;;
esac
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

if [ "${2:-}" = "--broadcast" ]; then
  if [ "$1" = "mainnet" ]; then
    [ "${GIT_COMMIT:-}" = "$(git rev-parse HEAD)" ] || { echo "STOP: GIT_COMMIT must be the checked-out audited commit" >&2; exit 1; }
    git diff --quiet HEAD -- src/contracts/v3 script foundry.toml lib || { echo "STOP: local contract changes" >&2; exit 1; }
  fi
  # The script writes the manifest during its simulation, before the transactions are sent.
  if ! forge script script/DeployProbexV3.s.sol --rpc-url "$RPC" --account "${PROBEX_KEYSTORE:-probex-deployer}" \
    --sender "$DEPLOYER_ADDRESS" --broadcast; then
    echo "STOP: broadcast failed. deployments/arc-$EXPECTED_CHAIN_ID-v3.json may list contracts that were never" >&2
    echo "deployed: compare it with broadcast/DeployProbexV3.s.sol/$EXPECTED_CHAIN_ID/run-latest.json, then delete it" >&2
    echo "before trying again. Do not commit it." >&2
    exit 1
  fi
else
  forge script script/DeployProbexV3.s.sol --rpc-url "$RPC" --sender "$DEPLOYER_ADDRESS"
fi
