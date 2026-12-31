# The exchange in an emergency

For the owner of Probex. First stop the harm, then look for the cause. Write down the time and every transaction.

## Stop everything now

This needs only the pauser wallet and a connection to Arc. The website, the server and the database may all be down.

```bash
export RPC=https://rpc.mainnet.arc.io EX=<the exchange, from its record deployments/arc-5042-exchange-....json>
cast send $EX "setPaused(bool)" true --account probex-pauser --rpc-url $RPC
cast call $EX "paused()(bool)" --rpc-url $RPC      # must print true
```

Without this computer: open the pauser wallet in any browser, go to the contract on `https://explorer.arc.io`, and use `setPaused` with `true` under
"Write contract" (once the source is shown there). The console does the same with one button.

| Paused | Not paused, on purpose |
|---|---|
| New matches. So nobody can get into a bet | Proposing, disputing, deciding and finalizing results |
| | Payouts, merging a YES with a NO, cancelling orders |

**A pause does not stop a wrong result.** Dispute it. `false` instead of `true` starts matches again. For one market: `setMarketPaused(bytes32,bool)`.

## Something is down

| What | What still works | Do this |
|---|---|---|
| The website | Everything on Arc. No new orders, and what the server has begun waits in the database | Nothing is lost. Go back to the last good version on Vercel |
| The server | Results, payouts by hand, cancelling on Arc. No new matches | Look at its log on Vercel within the hour: it says why it does not start. Redeploy once. If it stays down for longer, pause. Pay winners with the commands in [claim-from-the-contract.md](claim-from-the-contract.md) |
| Vercel, or our account there is paused | The same: website and server are both down | Pause the exchange. On Vercel, Usage and Billing say why. A paused free account does not come back by itself |
| The database | The same as when the server is down | Neon, "Restore". Read "Going back" below first |
| Arc or its public address | Nothing moves, for nobody | Wait and look at `https://status.arc.io`. When it is back, look at open disputes first: their time went on |
| The operator wallet is empty | Everything except matches and payouts by the server | Send it 1 USDC |
| This computer | The public site and the server. During the trial the site runs here, so then only Arc | Pause from another device if in doubt. The keystore files can be made again from the wallets |

## A wrong result was proposed

Anyone can dispute it for as long as the market says, at least 24 hours. It costs the market's bond, 25 USDC or more, which comes back when the final result is another one.

```bash
export USDC=0x3600000000000000000000000000000000000000 MARKET=<the market's id>
cast send $USDC "approve(address,uint256)" $EX <bond, 6 decimals: 25000000> --account <a wallet with USDC> --rpc-url $RPC
cast send $EX "dispute(bytes32)" $MARKET --account <the same wallet> --rpc-url $RPC
```

Then the arbiter Safe decides with `rule(bytes32,uint8)`: 1 is YES, 2 is NO, 3 is cancelled. It can do so only when the time to dispute
is over, also when the dispute came at once. From then on it has at least 48 hours. **Do not let that time run out:** after the
cancel time anybody can cancel the market, and then every token pays 0.50, also the losing ones.

After the time to dispute nothing can be changed any more. Tell the people who lost by it, and decide whether to pay them back from the fees.

## A wallet is lost or stolen

"Lost" means nobody has the key. "Stolen" means somebody else has it.

| Wallet | Lost | Stolen: the worst | Do this |
|---|---|---|---|
| Operator | No matches | Matches orders to its own advantage, but only inside what people signed. Spends its fee money | Pause. Stop the server: `vercel project pause probex-exchange`. Admin Safe: give the role to a new wallet, take it from the old one. `vercel project resume probex-exchange`, then [send the server again](#a-new-operator) |
| Proposer | No results. After the cancel time every token pays 0.50 | Proposes wrong results. If nobody disputes in time, they pay | Dispute every wrong one. Admin Safe: change the role |
| Pauser | Nobody can pause | Pauses, and lowers the limits to almost nothing. Takes nothing | Admin Safe: change the role, then resume. The Safe can set the limits back, up to the permanent ones, and that takes 2 days |
| Arbiter Safe (2 signers) | Disputes end in a cancel | **Decides disputes wrongly, also ones it starts itself. It can move everything that is locked to the wrong side.** Never before the time to dispute is over, so there are up to 24 hours or more to stop it | Admin Safe at once: take the role away. Pause. Then name a new arbiter |
| Admin Safe (2 signers) | No role can ever be changed, and the fees stay there. Results and payouts go on | **Gives itself every role. A new arbiter can decide only after 2 days, then the same harm as the arbiter.** It can also take the real arbiter away, so that disputes end at 0.50 | If two signers still have their keys: take back every role it gave, and move the admin to a new Safe (2 days). If not: pause, but the thief can resume. Tell everybody to cancel their orders and to set their permission to 0. Put up a new exchange |
| One signer of a Safe | Nothing. Two are left | Nothing alone | Replace this signer in both Safes the same day |
| Deploying wallet | Nothing | Nothing | Nothing. It has no power |

The permanent limits of the contract bound all of this, and no key can raise them: 50 USDC in bets for the trial. The contract of the opening gets its own, planned 1,000. Bonds of disputes come on top. USDC in people's own wallets can only be taken by a match they signed.

Changing a role takes two transactions of the admin Safe. The new wallet must not have one of the other roles. **A new arbiter
can decide only 2 days after it was named**, so name it the same day: a market is cancelled at 0.50 when nobody decided by its cancel time.
`cast call $EX "arbiterFrom(address)(uint256)" <wallet> --rpc-url $RPC` says from when, in seconds; 0 means no wait.

**Look every day** whether somebody disputed, and whether a role changed. The waiting times help only when somebody notices.

```bash
cast keccak "OPERATOR_ROLE"        # or PROPOSER_ROLE, ARBITER_ROLE, PAUSER_ROLE
cast calldata "revokeRole(bytes32,address)" <that value> <old wallet>
cast calldata "grantRole(bytes32,address)" <that value> <new wallet>
cast call $EX "hasRole(bytes32,address)(bool)" <that value> <wallet> --rpc-url $RPC
```

### A new operator

After the admin Safe gave the role to the new wallet:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/deploy/new-wallets.ps1 -Names probex-operator-2      # this first: it prints the address for the Safe
$env:OPERATOR_KEYSTORE = "probex-operator-2"; $env:EXCHANGE_OPERATOR = "<its address>"
& $bash scripts/deploy/exchange-host.sh <trading wallet>,<trading wallet> --go                         # as in step 5 of the runbook
```

The new wallet needs about 2 USDC for the network fees.

## Send something from a Safe

In the Safe app: New transaction, Transaction Builder, the address of the exchange, "Custom data", and paste what `cast calldata` printed. Two signers sign, one of them sends. Examples:

```bash
cast calldata "rule(bytes32,uint8)" $MARKET 2
cast calldata "scheduleLimitRaise((uint128,uint128,uint128))" "(10000000,25000000,50000000)"   # back to 10 / 25 / 50 USDC
cast calldata "applyLimitRaise()"                                                                # 2 days later
```

The last two are only for limits that were lowered. More than the permanent limits is refused, for everybody. The contract of the trial starts at its permanent limits, so there is nothing to raise.

**If the Safe app is down**, the Safe itself still works. Both signers must then be in a keystore on this computer (`cast wallet import`).

```bash
export SAFE=<the Safe> DATA=<what cast calldata printed> ZERO=0x0000000000000000000000000000000000000000
NONCE=$(cast call $SAFE "nonce()(uint256)" --rpc-url $RPC)
HASH=$(cast call $SAFE "getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)(bytes32)" $EX 0 $DATA 0 0 0 0 $ZERO $ZERO $NONCE --rpc-url $RPC)
A=$(cast wallet sign --no-hash $HASH --account <signer with the smaller address>)
B=$(cast wallet sign --no-hash $HASH --account <signer with the larger address>)
cast send $SAFE "execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)" $EX 0 $DATA 0 0 0 0 $ZERO $ZERO $A${B#0x} --account <one of them> --rpc-url $RPC
```

This way was practised with a real Safe 1.5.0 on a private copy of Arc. The order of the two signatures matters: the smaller address first.

## Going back

- **The website:** Vercel, Deployments, the last good one, "Instant Rollback".
- **The server:** the same in its own project. The free plan can go back only one version. It comes back **with its old settings**, so never after a stolen key. Only to a version that knows the
  same tables.
- **The database:** Neon can restore an earlier moment: 6 hours back on the free plan, up to 7 days on the paid one. Orders that people cancelled since that moment would wait again, and they are still
  signed. So in this order:
  1. Pause the exchange, then the project of the server on Vercel.
  2. Restore in Neon.
  3. Set `EXCHANGE_CLOSE_ORDERS_BEFORE` on Vercel to the time now: what `date +%s` prints. Resume the project and redeploy.
  4. The log says how many waiting orders were closed. While there is something to close, the server starts only when the exchange is paused.
  5. Look at the list of markets: hide again what was hidden since, add again what was added since, with the same words and times.
  6. Resume the exchange. What happened on Arc has read itself back in.
- **The contract** cannot be changed or taken back. To leave it: pause it, let the open markets end and pay out, send the fees (`sendFees()`), and put up a new one with a new deploying
  wallet, for about 0.13 USDC: [step 9 of the runbook](exchange-runbook.md#9-after-the-trial-the-exchange-of-the-opening-owner).

## Afterwards

Say what happened, which markets, and what people have to do. Write down the cause and add the test that would have found it.
