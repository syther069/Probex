# Get your money out without the website

On the exchange nobody has to claim: a final market pays every holder, straight into their wallet. If that does not happen, anyone can start it, without the website, our server or our
permission. You need a wallet with a little USDC for the network fee, and Foundry's [`cast`](https://getfoundry.sh).

**Mainnet is not open yet**, so there is nothing to pay there today.

Never paste a private key into a command. Import it once into an encrypted keystore: `cast wallet import me --interactive`.

```bash
export RPC=https://rpc.mainnet.arc.io
export EX=<the exchange, from its record deployments/arc-5042-exchange-....json>
export ME=<your wallet address>
export MARKET=<the market's id, from its page link>
cast chain-id --rpc-url $RPC                                                             # must print 5042
```

## Where it stands

```bash
cast call $EX "positions(bytes32,address)(uint128,uint128)" $MARKET $ME --rpc-url $RPC   # your YES and your NO
cast call $EX "market(bytes32)((uint40,uint40,uint32,uint40,uint40,uint8,uint8,uint128,uint128,address))" $MARKET --rpc-url $RPC
```

Amounts have 6 decimals: `1000000` is one token or 1 USDC. In the second answer, the sixth number is the state (1 open, 2 a result is proposed, 3 it is disputed, 4 final) and the seventh the result (1 YES, 2 NO, 3 cancelled).

## Get paid

```bash
# A result was proposed and nobody disputed it in time: make it final.
cast send $EX "finalize(bytes32)" $MARKET --account me --rpc-url $RPC
# Nobody proposed a result, or nobody decided a dispute, and the cancel time has passed: every token pays 0.50.
cast send $EX "cancelExpired(bytes32)" $MARKET --account me --rpc-url $RPC
# A final market: pay yourself, or a whole list of wallets.
cast send $EX "payOut(bytes32,address[])" $MARKET "[$ME]" --account me --rpc-url $RPC
# USDC refused a payment to you before: try it again.
cast send $EX "sendUnpaid(address)" $ME --account me --rpc-url $RPC
```

They only work when their time has come, and otherwise fail without changing anything.

**Not final yet, and you hold both sides.** One YES and one NO together are 1 USDC at any time, also while trading is paused:
`cast send $EX "merge(bytes32,uint128)" $MARKET <pairs> --account me --rpc-url $RPC`

## Leave completely

```bash
cast send $EX "cancelAllOrders()" --account me --rpc-url $RPC                             # every order you ever signed
cast send 0x3600000000000000000000000000000000000000 "approve(address,uint256)" $EX 0 --account me --rpc-url $RPC   # it can take nothing more
```
