#!/usr/bin/env bash
# Deploy ArcSignal V2.1 to Arc TESTNET (5042002). No secrets here: public addresses only.
#   bash scripts/deploy/deploy-testnet-v2_1.sh            simulate (default, sends nothing)
#   bash scripts/deploy/deploy-testnet-v2_1.sh --broadcast  sign with the arcsignal-deployer keystore and send
# The keystore comes from: cast wallet import arcsignal-deployer --interactive
set -euo pipefail
cd "$(dirname "$0")/../.."

export FOUNDRY_PROFILE=arc
export EXPECTED_CHAIN_ID=5042002
RPC=https://rpc.testnet.arc.io

export DEPLOYER_ADDRESS=0x0D7B555b919218430307a0Da2462EC2519D0b16f      # throwaway, keeps no role
export PROTOCOL_ADMIN=0xB54F8B18c26807411B064Ea336393EdF96013cCc        # testnet-only admin, no other role
export SETTLEMENT_ARBITER=0x6a9daC65A1F05B766D448360EaE885F76391FC8c
export PAUSE_GUARDIAN=0x6a9daC65A1F05B766D448360EaE885F76391FC8c
export PROTOCOL_TREASURY=0x6a9daC65A1F05B766D448360EaE885F76391FC8c
export MARKET_CREATOR=0x4c38dC03c3A7cc731e45F3d1AE52FA78095541fb
export RESOLUTION_OPERATOR=0x4c38dC03c3A7cc731e45F3d1AE52FA78095541fb
export SETTLEMENT_PROPOSER=0x4c38dC03c3A7cc731e45F3d1AE52FA78095541fb
export ALLOW_SINGLE_OPERATOR=false

export USDC_ADDRESS=0x3600000000000000000000000000000000000000
export MAX_MARKET_COLLATERAL=10000000000
export MAX_PROTOCOL_COLLATERAL=100000000000
export MAX_INITIAL_LIQUIDITY=1000000000
export PROTOCOL_FEE_BPS=50
export LP_FEE_BPS=100
export CATEGORY_METADATA_BASE_URI=https://arc-signal.xyz/categories
export ORACLE_IDENTIFIER=0x5945535f4f525f4e4f5f51554552590000000000000000000000000000000000
export ORACLE_MIN_LIVENESS=7200
export ORACLE_MAX_LIVENESS=604800
export ORACLE_MIN_BOND=10000000
export ORACLE_RULES_HASH=0x0000000000000000000000000000000000000000000000000000000000000001
export ORACLE_RULES_URI=https://arc-signal.xyz/oracle-rules.json
# keccak256 of the exact bytes of public/oracle-rules-event.json (git keeps them unconverted: .gitattributes -text)
export EVENT_ORACLE_RULES_HASH=0xfbb2b68dbfb55f682726f29cab0a247b60c13ff1b655edd5cf33d86c66012f80
export EVENT_ORACLE_RULES_URI=https://arc-signal.xyz/oracle-rules-event.json

[ "$(cast chain-id --rpc-url "$RPC")" = "5042002" ] || { echo "STOP: RPC is not Arc testnet"; exit 1; }

if [ "${1:-}" = "--broadcast" ]; then
  forge script script/DeployArcSignalV2_1.s.sol --rpc-url "$RPC" --account arcsignal-deployer --sender "$DEPLOYER_ADDRESS" --broadcast
else
  forge script script/DeployArcSignalV2_1.s.sol --rpc-url "$RPC" --sender "$DEPLOYER_ADDRESS"
fi
