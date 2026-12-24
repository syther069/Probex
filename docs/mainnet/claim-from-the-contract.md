# Get your money out without the website

A claim never needs the website, our server or our permission. You need the wallet that holds the tokens, a little USDC
for the network fee, and Foundry's [`cast`](https://getfoundry.sh). The contracts are the same ones the site uses.

**Mainnet is not open yet**, so there is nothing to claim there today.

Never paste a private key into a command. Import it once into an encrypted keystore: `cast wallet import me --interactive`.

```bash
export RPC=https://rpc.mainnet.arc.io
export FACTORY=<the V3 factory address, from deployments/arc-5042-v3.json>
export ME=<your wallet address>
cast chain-id --rpc-url $RPC                                     # must print 5042
```

## 1. Find the market

Use the address in the market's page link, or list them all:

```bash
cast call $FACTORY "allMarkets()(address[])" --rpc-url $RPC
export MARKET=<the market address>
cast call $FACTORY "isRegisteredMarket(address)(bool)" $MARKET --rpc-url $RPC      # must print true
```

## 2. See where it stands

```bash
cast call $MARKET "marketState()(uint8)" --rpc-url $RPC    # 0 open, 1 closed, 2 settled, 3 cancelled
cast call $MARKET "outcome()(uint8)" --rpc-url $RPC        # 0 none yet, 1 YES, 2 NO, 3 cancelled
export YES=$(cast call $MARKET "yesToken()(address)" --rpc-url $RPC)
export NO=$(cast call $MARKET "noToken()(address)" --rpc-url $RPC)
cast call $YES "balanceOf(address)(uint256)" $ME --rpc-url $RPC
cast call $NO "balanceOf(address)(uint256)" $ME --rpc-url $RPC
```

Amounts have 6 decimals: `1000000` is one token. Use the plain number, not the short form that `cast` prints in brackets.

## 3. Take the money

**Settled market.** Every winning token pays 1 USDC. No approval is needed.

```bash
cast send $MARKET "redeemWinning(uint256,address)" <winning tokens> $ME --account me --rpc-url $RPC
```

**Cancelled market.** Every YES and every NO token pays 0.50 USDC. Use `0` for a side you do not hold.

```bash
cast send $MARKET "redeemVoided(uint256,uint256,address)" <YES tokens> <NO tokens> $ME --account me --rpc-url $RPC
```

**Not settled yet, and you hold both sides.** One YES and one NO together are worth 1 USDC at any time before the result,
also while trading is paused.

```bash
cast send $MARKET "redeemPairs(uint256,address)" <pairs> $ME --account me --rpc-url $RPC
```

## If the market is stuck

Anyone can press these. They only work when their time has come, and otherwise fail without changing anything.

```bash
# A result was proposed and nobody disputed it in time: make it final.
cast send $MARKET "settleResolution()" --account me --rpc-url $RPC

# Nobody proposed a result, or a dispute was never decided, and the cancel time has passed.
cast call $MARKET "voidAfter()(uint64)" --rpc-url $RPC           # the cancel time, in seconds since 1970
cast send $MARKET "voidExpiredMarket()" --account me --rpc-url $RPC
```

Then claim as in step 3.
