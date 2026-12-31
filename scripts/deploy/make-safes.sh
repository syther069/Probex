#!/usr/bin/env bash
# Makes the two Safes of the exchange on Arc mainnet, admin and arbiter: each with the same three signers, 2 signatures needed.
# Paid by the deploying wallet, about 0.02 USDC. The signers sign nothing here. Without --send nothing is sent.
#   bash scripts/deploy/make-safes.sh <deploying wallet> <signer> <signer> <signer> [--send]
# It uses Safe's own factory and contracts 1.5.0 on Arc, and reads everything back. Running it again makes no second pair: the
# address of a Safe follows from its signers, so it finds the ones that are there.
# ARC_MAINNET_RPC_URL names another node. On this computer it is a practice run with an unlocked wallet.
set -euo pipefail
stop() { echo "STOP: $*" >&2; exit 1; }
SEND=""; args=()
for a in "$@"; do if [ "$a" = --send ]; then SEND=yes; else args+=("$a"); fi; done
[ ${#args[@]} -eq 4 ] || { echo "usage: bash scripts/deploy/make-safes.sh <deploying wallet> <signer> <signer> <signer> [--send]" >&2; exit 2; }
command -v cast >/dev/null || stop "Foundry (cast) is not installed"
RPC="${ARC_MAINNET_RPC_URL:-https://rpc.mainnet.arc.io}"
[ "$(cast chain-id --rpc-url "$RPC" 2>/dev/null)" = 5042 ] || stop "the node does not answer as Arc mainnet (chain 5042)"

# Safe 1.5.0, the same addresses and code hash as in script/DeployProbexExchange.s.sol.
FACTORY=0x14F2982D601c9458F93bd70B218933A6f8165e7b
SINGLETON=0xEdd160fEBBD92E350D4D398fb636302fccd67C7e
HANDLER=0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4
CODEHASH=0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f
ZERO=0x0000000000000000000000000000000000000000
for c in "$FACTORY" "$SINGLETON" "$HANDLER"; do [ "$(cast code "$c" --rpc-url "$RPC")" != 0x ] || stop "there is no contract of Safe at $c"; done

for a in "${args[@]}"; do
  [[ "$a" =~ ^0x[0-9a-fA-F]{40}$ ]] || stop "$a is not an address"
  [ "$(cast to-check-sum-address "$a")" = "$a" ] || stop "$a has a typing mistake, or was not copied with its large and small letters"
  case "$a" in 0x93c55fDC841835fB61b944C6970f334AD4A2A5d6|0xA53Ad24909d9E5f4eE015b90EAA0fbA5C0B9A9a5) stop "$a is a compromised wallet" ;; esac
  [ "$(cast code "$a" --rpc-url "$RPC")" = 0x ] || stop "$a is a contract, not a wallet"
done
[ "$(printf '%s\n' "${args[@]}" | sort -u | wc -l)" -eq 4 ] || stop "one address is there twice"
FROM="${args[0]}"; OWNERS="[${args[1]},${args[2]},${args[3]}]"
SETUP="$(cast calldata "setup(address[],uint256,address,bytes,address,address,uint256,address)" "$OWNERS" 2 $ZERO 0x $HANDLER $ZERO 0 $ZERO)"
CREATE='createProxyWithNonce(address,bytes,uint256)(address)'

# The address follows from the factory, the code of the proxy, the signers and the number.
PROXY="$(cast call $FACTORY 'proxyCreationCode()(bytes)' --rpc-url "$RPC")"
INIT="$(cast concat-hex "$PROXY" "$(cast to-uint256 $SINGLETON)")"
address() { # number
  local salt; salt="$(cast keccak "$(cast concat-hex "$(cast keccak "$SETUP")" "$(cast to-uint256 "$1")")")"
  cast create2 --deployer $FACTORY --salt "$salt" --init-code "$INIT" | grep -oE '0x[0-9a-fA-F]{40}' | tail -1
}
check() { # name, address
  [ "$(cast keccak "$(cast code "$2" --rpc-url "$RPC")")" = $CODEHASH ] || stop "the $1 at $2 does not have the code of a Safe"
  [ "$(cast parse-bytes32-address "$(cast storage "$2" 0 --rpc-url "$RPC")")" = $SINGLETON ] || stop "the $1 uses another contract than Safe 1.5.0"
  [ "$(cast call "$2" 'getThreshold()(uint256)' --rpc-url "$RPC")" = 2 ] || stop "the $1 does not need exactly 2 signatures"
  [ "$(cast call "$2" 'getOwners()(address[])' --rpc-url "$RPC" | tr -d ' ')" = "$OWNERS" ] || stop "the $1 has other signers"
  [ "$(cast call "$2" 'getModulesPaginated(address,uint256)(address[],address)' 0x0000000000000000000000000000000000000001 10 --rpc-url "$RPC" | head -1)" = "[]" ] || stop "the $1 has a module"
}

ADMIN="$(address 1)"; ARBITER="$(address 2)"
echo "Two Safes on Arc mainnet, each with these signers, 2 of 3 needed:"
printf '  %s\n' "${args[@]:1}"
echo "Paid by $FROM"
for pair in "admin $ADMIN 1" "arbiter $ARBITER 2"; do
  read -r name safe number <<<"$pair"
  if [ "$(cast code "$safe" --rpc-url "$RPC")" != 0x ]; then echo "  $name: is there already"; check "$name" "$safe"; continue; fi
  told="$(cast call $FACTORY "$CREATE" $SINGLETON "$SETUP" "$number" --from "$FROM" --rpc-url "$RPC")" || stop "the factory refuses the $name"
  [ "$told" = "$safe" ] || stop "the factory names another address for the $name than expected"
  if [ -z "$SEND" ]; then echo "  $name: would be made at $safe"; continue; fi
  sign=(--account "${PROBEX_KEYSTORE:-probex-deployer}" --from "$FROM")
  [[ "$RPC" =~ ^https?://(127\.0\.0\.1|localhost)(:|/|$) ]] && sign=(--unlocked --from "$FROM")
  echo "  $name: making it at $safe. Type the password of the deploying wallet when it asks"
  cast send $FACTORY "${CREATE%(address)}" $SINGLETON "$SETUP" "$number" "${sign[@]}" --rpc-url "$RPC" >/dev/null || stop "the $name was not made, or its answer got lost. Start this again: it looks first"
  check "$name" "$safe"
done
[ -n "$SEND" ] || { echo "Nothing was sent. To do it: the same command with --send"; exit 0; }
echo "Read back from Arc: both are Safes 1.5.0 with these signers, 2 of 3, and no module."
echo "ADMIN_SAFE=$ADMIN"
echo "ARBITER_SAFE=$ARBITER"
