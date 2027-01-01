#!/usr/bin/env bash
# Practises scripts/deploy/deploy-exchange.sh on this computer. Nothing is sent to a real network.
#   bash test/exchange-deploy/practice.sh private <empty folder>   a fresh private chain with stand-ins for USDC and the Safes
#   bash test/exchange-deploy/practice.sh fork <empty folder>      a private copy of Arc mainnet with its real USDC and Safes
# Port 8547 (PORT names another one). The wallets are anvil's public test keys: they are worth nothing anywhere.
set -euo pipefail
cd "$(dirname "$0")/../.."
KIND="${1:?private or fork}"; WORK="${2:?an empty folder}"; mkdir -p "$WORK"; WORK="$(cd "$WORK" && pwd)"
PORT="${PORT:-8547}"; A="http://127.0.0.1:$PORT"; WORDS="test test test test test test test test test test test junk"
RECORD=deployments/dry-run/arc-5042-exchange-trial.json SECOND=deployments/dry-run/arc-5042-exchange-opening.json
step() { echo; echo "== $*"; }
fail() { echo "PRACTICE FAILED: $*" >&2; exit 1; }
# The addresses of these words, by number. `cast wallet address` gives the same.
W700=0x25E56a4625293Fa350F3c754ec21a7Ad0BF20C35 W701=0x9Ba75bD17B2D9fd791eAbfB63bfC759491Fb797a W702=0xaEc2eDc2285Cb58Ef11825020B3aE8f7eF5D69ce W703=0x9F5eC7Bf27d202fA868644030e1C1e90aFD5f1aE
W704=0x999f3c64fc060CbEa8f93165B34cc1460d2d7eb1 W705=0x56bfd4d733941775A3a425bC9159Cf1f9B349bce W706=0xD872476FA8f644936373D0bEceF86F6cAe29fF8a
W707=0x009826D8012fAbEdCaD156ac314BF759FBc244ee W710=0x765881490aD1f0e46Dd74D797AA724c0ef7fbc3F W720=0x67F8F9372024450ce51FdFd55dD5e1FE08762b90
W721=0xEcEC21fafBB0CCbce593ADf563a3eC0eD86165F4
addr() { local n="W$1"; echo "${!n}"; }
rpc() { # method, text values
  local m="$1" p; shift; p=$(printf ',"%s"' "$@"); [ $# -gt 0 ] || p=","
  printf '{"jsonrpc":"2.0","id":1,"method":"%s","params":[%s]}' "$m" "${p:1}" | curl -sf -H 'content-type: application/json' -d @- "$A" | grep -q '"result"' || fail "$m"
}
nonce() { echo $(($(printf '{"jsonrpc":"2.0","id":1,"method":"eth_getTransactionCount","params":["%s","latest"]}' "$1" | curl -s -H 'content-type: application/json' -d @- "$A" | sed 's/.*"result":"\([^"]*\)".*/\1/'))); }

args=(--port "$PORT" --chain-id 5042 --base-fee 20000000000 --hardfork osaka --enable-tx-gas-limit --silent)
[ "$KIND" = fork ] && args=(--fork-url https://rpc.mainnet.arc.io --port "$PORT" --hardfork osaka --enable-tx-gas-limit --silent)
! cast chain-id --rpc-url "$A" >/dev/null 2>&1 || fail "port $PORT is in use"
anvil "${args[@]}" > "$WORK/anvil.log" 2>&1 & NODE=$!
trap 'kill $NODE 2>/dev/null || true; git diff --quiet -- foundry.toml || [ ! -f "$WORK/foundry.toml" ] || cp "$WORK/foundry.toml" foundry.toml' EXIT
for _ in $(seq 60); do [ "$(cast chain-id --rpc-url "$A" 2>/dev/null)" = 5042 ] && break; sleep 0.3; done
rm -f "$RECORD" "${RECORD%.json}.source.json" "$SECOND" "${SECOND%.json}.source.json"

# forge asks the owner for the password. Here a stand-in for the command unlocks the test keystore from a file.
mkdir -p "$WORK/keys" "$WORK/bin"; printf practice > "$WORK/password"
for k in 700:good 701:second 709:other; do [ -f "$WORK/keys/${k#*:}" ] || cast wallet import "${k#*:}" --keystore-dir "$WORK/keys" --mnemonic "$WORDS" --mnemonic-index "${k%:*}" --unsafe-password practice >/dev/null; done
REAL="$(command -v forge)"
cat > "$WORK/bin/forge" <<WRAP
#!/usr/bin/env bash
args=(); while [ \$# -gt 0 ]; do if [ "\$1" = --account ]; then args+=(--keystore "$(cygpath -m "$WORK" 2>/dev/null || echo "$WORK")/keys/\$2" --password-file "$(cygpath -m "$WORK" 2>/dev/null || echo "$WORK")/password"); shift 2; else args+=("\$1"); shift; fi; done
# The same build for every run of this practice, which saves minutes.
[ "\${args[0]}" != script ] || args+=(--out "$(cygpath -m "$WORK" 2>/dev/null || echo "$WORK")/out" --cache-path "$(cygpath -m "$WORK" 2>/dev/null || echo "$WORK")/cache")
exec "$REAL" "\${args[@]}"
WRAP
chmod +x "$WORK/bin/forge"; export PATH="$WORK/bin:$PATH" ARC_MAINNET_RPC_URL="$A" PROBEX_KEYSTORE=good

S1=$(addr 705) S2=$(addr 706) S3=$(addr 707); DEPLOYER=$(addr 700) PAUSER=$(addr 704)
for w in "$DEPLOYER" "$(addr 701)" "$S1" "$S2" "$PAUSER"; do rpc anvil_setBalance "$w" 0xde0b6b3a7640000; done # 1 USDC each
if [ "$KIND" = fork ]; then
  step "Two Safes 1.5.0 from the factory on Arc, 2 of 3"
  F=0x14F2982D601c9458F93bd70B218933A6f8165e7b L2=0xEdd160fEBBD92E350D4D398fb636302fccd67C7e H=0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4 Z=0x0000000000000000000000000000000000000000
  INIT=$(cast calldata "setup(address[],uint256,address,bytes,address,address,uint256,address)" "[$S1,$S2,$S3]" 2 $Z 0x $H $Z 0 $Z)
  make_safe() { cast call $F 'createProxyWithNonce(address,bytes,uint256)(address)' $L2 "$INIT" "$1" --rpc-url "$A"; cast send $F 'createProxyWithNonce(address,bytes,uint256)' $L2 "$INIT" "$1" --mnemonic "$WORDS" --mnemonic-index 705 --rpc-url "$A" --json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.error('  gas of one Safe:',parseInt(JSON.parse(s).gasUsed)))"; }
  ADMIN=$(make_safe 1) ARBITER=$(make_safe 2)
else
  step "A fresh chain with stand-ins for USDC and the Safes"
  part() { node -e 'console.log(JSON.parse(require("fs").readFileSync("out/DeployProbexExchange.t.sol/" + process.argv[1] + ".json")).deployedBytecode.object)' "$1"; }
  rpc anvil_setCode 0x3600000000000000000000000000000000000000 "$(part SixDecimals)"
  rpc anvil_setCode 0xEdd160fEBBD92E350D4D398fb636302fccd67C7e "$(part SafeAnswers)"
  proxy=0x$(sed -n '/PROXY_150 =/{n;s/.*hex"\([0-9a-f]*\)".*/\1/p}' test/exchange-deploy/DeployProbexExchange.t.sol)
  ADMIN=$(addr 720) ARBITER=$(addr 721)
  for s in $ADMIN $ARBITER; do
    rpc anvil_setCode "$s" "$proxy"
    rpc anvil_setStorageAt "$s" 0x0 0x000000000000000000000000edd160febbd92e350d4d398fb636302fccd67c7e
    cast send "$s" "setUp(address[],uint256)" "[$S1,$S2,$S3]" 2 --mnemonic "$WORDS" --mnemonic-index 705 --rpc-url "$A" >/dev/null
  done
fi
echo "  admin $ADMIN, arbiter $ARBITER"

cat > "$WORK/good.env" <<SET
EXCHANGE_NAME=trial
EXCHANGE_REVIEWED_COMMIT=$(git rev-parse HEAD)
DEPLOYER_ADDRESS=$DEPLOYER
ADMIN_SAFE=$ADMIN
ARBITER_SAFE=$ARBITER
PROPOSER_WALLET=$(addr 703)
PAUSER_WALLET=$PAUSER
OPERATOR_WALLET=$(addr 702)
TREASURY=$ADMIN
LIMIT_ORDER_USDC=10
LIMIT_MARKET_USDC=25
LIMIT_TOTAL_USDC=50
PERMANENT_ORDER_USDC=10
PERMANENT_MARKET_USDC=25
PERMANENT_TOTAL_USDC=50
SET
D=(bash scripts/deploy/deploy-exchange.sh)
export EXCHANGE_SETTINGS="$WORK/good.env"
# refuse <expected words> <settings changes...>: the dry run must stop with these words.
refuse() {
  local words="$1" file; shift; file="$(mktemp "$WORK/bad.XXXX")"; cp "$WORK/good.env" "$file"
  for change in "$@"; do sed -i "s|^${change%%=*}=.*|$change|" "$file"; done
  local said; said="$(EXCHANGE_SETTINGS="$file" "${D[@]}" 2>&1)" && { echo "$said"; fail "not refused: $words"; }
  grep -qF "$words" <<<"$said" || { echo "$said"; fail "refused for another reason than: $words"; }
  echo "  refused: $words"
}

step "Dry run"
"${D[@]}" | tee "$WORK/dry.txt"
[ "$(nonce "$DEPLOYER")" = 0 ] || fail "the dry run sent something"

step "Mistakes in the settings"
if [ "$KIND" = private ]; then
refuse "PAUSER_WALLET looks like a private key" "PAUSER_WALLET=0x$(printf 'ab%.0s' $(seq 32))"
refuse "not filled in: TREASURY" "TREASURY="
refuse "EXCHANGE_NAME must be one word" "EXCHANGE_NAME=../trial"
refuse "LIMIT_TOTAL_USDC must be whole USDC" "LIMIT_TOTAL_USDC=50.5"
refuse "src/contracts/exchange is not the reviewed one" "EXCHANGE_REVIEWED_COMMIT=$(git rev-parse db7f695)"
(ARC_MAINNET_RPC_URL=https://rpc.testnet.arc.io refuse "the node does not answer as Arc mainnet")
if git diff --quiet HEAD -- foundry.toml; then
  cp foundry.toml "$WORK/foundry.toml"; echo "# changed" >> foundry.toml
  refuse "changes that are not committed"
  cp "$WORK/foundry.toml" foundry.toml
fi
refuse "PAUSER_WALLET has a typing mistake" "PAUSER_WALLET=0x999f3c64fc060CbEa8f93165B34cc1460d2d7be1"
refuse "one wallet has two roles" "PROPOSER_WALLET=$PAUSER"
refuse "a compromised wallet is used" "PROPOSER_WALLET=0x93c55fDC841835fB61b944C6970f334AD4A2A5d6"
refuse "PERMANENT_TOTAL_USDC is above 1,000 USDC" "PERMANENT_TOTAL_USDC=1001"
fi
refuse "the admin has no code on Arc: it must be a Safe" "ADMIN_SAFE=$(addr 710)" "TREASURY=$(addr 710)"

step "Mistakes while sending"
said() { grep -E "^STOP|Error:" "$1" | tail -2 | sed 's/^/  /'; }
(echo no | "${D[@]}" --send > "$WORK/no.txt" 2>&1 && fail "sent without DEPLOY"; said "$WORK/no.txt")
(echo DEPLOY | PROBEX_KEYSTORE=other "${D[@]}" --send > "$WORK/other.txt" 2>&1 && fail "sent with another key"; said "$WORK/other.txt")
rpc anvil_setBalance "$DEPLOYER" 0x2386f26fc10000 # 0.01 USDC
(echo DEPLOY | "${D[@]}" --send > "$WORK/poor.txt" 2>&1 && fail "sent with too little USDC"; said "$WORK/poor.txt")
[ "$(nonce "$DEPLOYER")" = 0 ] || fail "one of them sent something"
rpc anvil_setBalance "$DEPLOYER" 0xde0b6b3a7640000

step "For real, on this private chain"
echo DEPLOY | "${D[@]}" --send > "$WORK/send.txt" 2>&1 || { tail -30 "$WORK/send.txt"; fail "sending"; }
sed -n '/^Sent:/,$p' "$WORK/send.txt"
[ -f "$RECORD" ] || fail "no record"
get() { node -e 'const v=process.argv[2].split(".").reduce((o,k)=>o[k],JSON.parse(require("fs").readFileSync(process.argv[1])));console.log(v)' "$RECORD" "$1"; }
EX=$(get exchange); TX=$(get transaction)
gas=$(cast receipt "$TX" gasUsed --rpc-url "$A"); echo "  Gas used: $gas. At 20 gwei $(node -p "($gas*20/1e9).toFixed(4)") USDC, at 25 gwei $(node -p "($gas*25/1e9).toFixed(4)") USDC"
echo "  Left in the deploying wallet: $(cast balance "$DEPLOYER" --ether --rpc-url "$A") USDC"

step "Again, by mistake"
(echo DEPLOY | "${D[@]}" --send > "$WORK/again.txt" 2>&1 && fail "sent twice"; said "$WORK/again.txt")
mv "$RECORD" "$WORK/record.json"
(echo DEPLOY | "${D[@]}" --send > "$WORK/again2.txt" 2>&1 && fail "sent twice without a record"; said "$WORK/again2.txt")
step "The record is lost: --check makes it again"
"${D[@]}" --check "$TX"; cmp "$RECORD" "$WORK/record.json" && echo "  the same record"

step "Stop and go on, straight from the pauser wallet"
by() { local i="$1"; shift; cast send "$EX" "$@" --mnemonic "$WORDS" --mnemonic-index "$i" --rpc-url "$A" --json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s);console.log('  status',r.status,'gas',parseInt(r.gasUsed))})"; }
by 704 "setPaused(bool)" true; echo "  paused: $(cast call "$EX" 'paused()(bool)' --rpc-url "$A")"
("${D[@]}" --check > "$WORK/paused.txt" 2>&1 && fail "a paused exchange passed"; grep -E "Error|STOP" "$WORK/paused.txt" | sed 's/^/  /')
by 704 "setPaused(bool)" false; echo "  paused: $(cast call "$EX" 'paused()(bool)' --rpc-url "$A")"
if cast call "$EX" "setPaused(bool)" true --from "$DEPLOYER" --rpc-url "$A" >/dev/null 2>&1; then fail "the deploying wallet can pause"; else echo "  the deploying wallet cannot pause"; fi

step "The opening gets an exchange of its own"
sed -e 's/^EXCHANGE_NAME=.*/EXCHANGE_NAME=opening/' -e 's/^LIMIT_ORDER_USDC=.*/LIMIT_ORDER_USDC=50/' -e 's/^LIMIT_MARKET_USDC=.*/LIMIT_MARKET_USDC=100/' -e 's/^LIMIT_TOTAL_USDC=.*/LIMIT_TOTAL_USDC=500/' \
  -e 's/^PERMANENT_ORDER_USDC=.*/PERMANENT_ORDER_USDC=100/' -e 's/^PERMANENT_MARKET_USDC=.*/PERMANENT_MARKET_USDC=250/' -e 's/^PERMANENT_TOTAL_USDC=.*/PERMANENT_TOTAL_USDC=1000/' "$WORK/good.env" > "$WORK/old-deployer.env"
sed "s/^DEPLOYER_ADDRESS=.*/DEPLOYER_ADDRESS=$(addr 701)/" "$WORK/old-deployer.env" > "$WORK/opening.env"
TRIAL="$EX"; export EXCHANGE_SETTINGS="$WORK/opening.env" PROBEX_KEYSTORE=second
(echo DEPLOY | "${D[@]}" --send > "$WORK/open.txt" 2>&1 && fail "sent while the trial is open"; said "$WORK/open.txt")
[ "$(nonce "$(addr 701)")" = 0 ] || fail "it sent something"
by 704 "setPaused(bool)" true
# The deploying wallet of the trial may go on, now that the trial is paused. Only looked at here; a new wallet sends below.
EXCHANGE_SETTINGS="$WORK/old-deployer.env" PROBEX_KEYSTORE=good "${D[@]}" > "$WORK/old.txt" 2>&1 || { cat "$WORK/old.txt"; fail "the old deploying wallet was refused"; }
echo "  the old deploying wallet may make the next one"
echo DEPLOY | "${D[@]}" --send > "$WORK/second.txt" 2>&1 || { tail -30 "$WORK/second.txt"; fail "sending the second"; }
sed -n '/^Sent:/,$p' "$WORK/second.txt"
cmp "$RECORD" "$WORK/record.json" && echo "  the record of the trial did not change"
RECORD_FIRST="$RECORD"; RECORD="$SECOND"; EX=$(get exchange); TX=$(get transaction)
[ "$EX" != "$TRIAL" ] || fail "the same address"

if [ "$KIND" = fork ]; then
  step "The admin Safe, without the Safe app: it can raise the limits of the opening, never those of the trial"
  by_safe() { # safe, data: two signers sign the same hash, anyone sends it
    local n h; n=$(cast call "$1" 'nonce()(uint256)' --rpc-url "$A")
    h=$(cast call "$1" 'getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)(bytes32)' "$EX" 0 "$2" 0 0 0 0 $Z $Z "$n" --rpc-url "$A")
    local sigs; sigs=$(for i in 705 706; do echo "$(addr $i | tr 'A-F' 'a-f') $(cast wallet sign --no-hash "$h" --mnemonic "$WORDS" --mnemonic-index $i)"; done | sort | cut -d' ' -f2 | sed 's/^0x//' | tr -d '\n')
    cast send "$1" 'execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)' "$EX" 0 "$2" 0 0 0 0 $Z $Z "0x$sigs" --mnemonic "$WORDS" --mnemonic-index 705 --rpc-url "$A" --json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s);if(r.status!=='0x1')process.exit(1);console.log('  status',r.status,'gas',parseInt(r.gasUsed))})"
  }
  RAISE="$(cast calldata 'scheduleLimitRaise((uint128,uint128,uint128))' '(100000000,250000000,1000000000)')"
  if (EX="$TRIAL" by_safe "$ADMIN" "$RAISE") >/dev/null 2>&1; then fail "the trial was raised"; else echo "  the trial: refused"; fi
  by_safe "$ADMIN" "$RAISE"
  if (by_safe "$ADMIN" "$(cast calldata 'applyLimitRaise()')") >/dev/null 2>&1; then fail "raised too early"; else echo "  applying at once is refused"; fi
  rpc evm_increaseTime 0x2a301; rpc evm_mine
  by_safe "$ADMIN" "$(cast calldata 'applyLimitRaise()')"
  echo "  limits: $(cast call "$EX" 'limits()(uint128,uint128,uint128)' --rpc-url "$A" | cut -d' ' -f1 | tr '\n' ' ')"
  echo "  and the pauser lowers them at once"; by 704 "lowerLimits((uint128,uint128,uint128))" "(50000000,100000000,500000000)"
fi

step "The source file for the explorer gives the same code"
SOLC="$(ls "${APPDATA:-$HOME/.local/share}"/svm/0.8.35/solc-0.8.35* "$HOME"/.svm/0.8.35/solc-0.8.35 2>/dev/null | head -1 || true)"
[ -n "$SOLC" ] || fail "no solc 0.8.35 to check with"
"$SOLC" --standard-json < "${RECORD%.json}.source.json" > "$WORK/built.json"
cast tx "$TX" input --rpc-url "$A" > "$WORK/input.txt"
node -e '
const fs = require("fs"); const [built, record, input] = process.argv.slice(1);
const code = JSON.parse(fs.readFileSync(built)).contracts["src/contracts/exchange/ProbexExchange.sol"].ProbexExchange.evm.bytecode.object;
const settings = JSON.parse(fs.readFileSync(record)).constructorArguments.slice(2);
if (fs.readFileSync(input, "utf8").trim() !== "0x" + code + settings) { console.error("  another code"); process.exit(1); }
console.log("  yes:", code.length / 2, "bytes, then the settings");' "$WORK/built.json" "$RECORD" "$WORK/input.txt" || fail "the source file"
rm -f "$RECORD_FIRST" "${RECORD_FIRST%.json}.source.json" "$SECOND" "${SECOND%.json}.source.json"
echo; echo "PRACTICE ($KIND) PASSED"
