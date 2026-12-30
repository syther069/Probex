# Mainnet incident runbook (owner)

> **Not in use.** This is for version 3, which was never deployed. Mainnet is built with the exchange now: [exchange-emergency.md](exchange-emergency.md).

First stop the harm, then find the cause. Write down the time and every transaction.

## The first five minutes

**Pause** when money can still go in and should not: a contract problem, wrong prices on many markets, a stolen creator
key. Console, **Controls**, pause. If the site is down, from the guardian wallet:

```bash
export RPC=https://rpc.mainnet.arc.io  FACTORY=<factory>  ORACLE=<settlement oracle>
cast send $FACTORY "setGlobalExposurePaused(bool)" true --account guardian --rpc-url $RPC       # false to resume
cast send $FACTORY "setMarketExposurePaused(address,bool)" <market> true --account guardian --rpc-url $RPC   # one market
```

| A pause stops | A pause does not stop |
|---|---|
| Buying, selling, adding liquidity, new markets | Claims, merging equal YES and NO, removing liquidity |
| | Results: requests, proposals, disputes, decisions and the cancel time all go on |

So a pause does **not** help against a wrong result. Dispute it.

Taking the website down, or setting `MAINTENANCE_MODE=true`, does not stop the contracts. Setting mainnet back to
`prelaunch` hides the claim buttons and switches the console's actions off, so do not use it as an emergency stop once
people hold positions.

## A wrong result was proposed

You have 24 hours, counted from the proposal.

1. On the market page, press **Dispute** with the dispute wallet. It asks for exactly the market's bond (50 USDC).
   Without the site:

   ```bash
   export MARKET=<market>  USDC=0x3600000000000000000000000000000000000000
   export KEY=$(cast call $MARKET "oracleRequestKey()(bytes32)" --rpc-url $RPC)
   cast call $MARKET "proposerBond()(uint128)" --rpc-url $RPC
   cast send $USDC "approve(address,uint256)" $ORACLE <bond> --account dispute --rpc-url $RPC
   cast send $ORACLE "disputeOutcome(bytes32)" $KEY --account dispute --rpc-url $RPC
   ```

2. The arbiter Safe decides, before the market's cancel time (`voidAfter`). Call `arbitrate(bytes32 requestKey, int256 finalPrice)`
   on the settlement oracle with one of: `1000000000000000000` for YES, `0` for NO, `500000000000000000` for cancelled.
   The contract refuses any other number. If the decision differs from the proposal, the disputer gets the bond back.
   If it is the same, the bond goes to the treasury.
3. If the arbiter does not decide in time, anyone can cancel the market, and every token pays 0.50 USDC.
4. If you did not propose it, the proposer key is stolen. Go to the next section.

**The dispute time is over and the result is wrong:** it cannot be undone. Tell the holders, and decide whether to make
them whole from the treasury. Do not try to fix it with a second market.

## A key is stolen or lost

| Wallet | What a thief can do | Do this |
|---|---|---|
| Result proposer | Propose wrong results. No money moves unless nobody disputes | Dispute every wrong one. Admin Safe: `setProposer(<new>)` on the oracle. It works at once, also for open requests |
| Market creator | Create bad markets and spend the seed money in that wallet | Pause. Admin Safe: `revokeRole(<creator role>, <old>)` on the factory |
| Resolution operator | Request results, and close early the event markets that allow it. It cannot choose a result | Admin Safe: `revokeRole(<operator role>, <old>)` |
| Pause guardian | Pause everything and lower the caps. It cannot take money | Admin Safe: `revokeRole(<pauser role>, <old>)`, grant the role to a new wallet, unpause with it. Raising the caps again takes 2 days |
| Dispute wallet | Spend what is in it. It has no role | Empty it, make a new one |
| One signer of a Safe | Nothing alone | Replace the signer in the Safe today |
| Arbiter Safe | Decide disputes wrongly, only where someone disputed | Admin Safe: `setArbiter(<new Safe>)` on the oracle. It works at once |
| Admin Safe | Change every role | Pause first, then get users out. The contracts have no owner above the admin |

The role values, and who has them:

```bash
for r in MARKET_CREATOR_ROLE RESOLUTION_OPERATOR_ROLE PAUSER_ROLE; do cast call $FACTORY "$r()(bytes32)" --rpc-url $RPC; done
cast call $FACTORY "hasRole(bytes32,address)(bool)" <role> <wallet> --rpc-url $RPC
```

Then grant the role to the new wallet from the admin Safe (`grantRole(bytes32,address)`), change the key on Vercel,
redeploy, and move what is left out of the old wallet. Settling and creating both refuse to run while a key on Vercel
does not match its role on the chain.

## Prices

- **CoinGecko and Chainlink clearly disagree:** the console only allows a cancel. Check the price in a second place first.
  If one of them is simply late, wait: there are about 2 days to propose.
- **Chainlink has no price after the close yet:** wait, up to 26 hours.
- **CoinGecko does not answer:** press again. If its price for that minute is gone (after about a day), the result needs the
  market's written rules and a source, by hand.
- **The page says "check" for someone's proposal:** it could not decide for you. Look at the price yourself before the
  dispute time ends.

## Something is down

| What | What still works | Do this |
|---|---|---|
| The website | The contracts. People can claim: [claim-from-the-contract.md](claim-from-the-contract.md) | Roll back to the last good deployment on Vercel. Share that page |
| Our RPC | The website reads the public RPC only where no private one is set | Change `ARC_RPC_URL_MAINNET`, redeploy. Until then buys are refused, because the daily limit cannot be read |
| The mainnet database | Trades, balances and claims come from the chain | Restore it in Neon, then press **Update site** until it has caught up. The index can be rebuilt from the chain; the approvals and the action log cannot |
| The accounts database | Everything for users | Nobody can sign in to the console. Restore it. Pause and settle with `cast` in the meantime |
| Arc itself | Nothing moves, also not for a thief | Wait. Times keep running, so check open disputes first when it is back |

## Settle without the console

The same steps as the Settlement page. Read the market's rules first: the console's price checks are not there to stop you.

```bash
cast send $MARKET "requestResolution()" --account operator --rpc-url $RPC                                 # after the close
export KEY=$(cast call $MARKET "oracleRequestKey()(bytes32)" --rpc-url $RPC)
cast send $ORACLE "proposeOutcome(bytes32,int256)" $KEY <1000000000000000000 | 0 | 500000000000000000> --account proposer --rpc-url $RPC
cast send $MARKET "settleResolution()" --account operator --rpc-url $RPC                                  # after the dispute time
```

Do not use the factory's `batch…` calls with `cast`. They report success even when the market refused or ran out of gas,
so nothing happens and nothing tells you. The console measures the gas and checks the result. Closing an event market early
is only possible through such a call, so do that from the console.

A dispute that was open when the market was cancelled: `cast send $ORACLE "closeVoided(bytes32)" $KEY`, then the arbiter
Safe calls `releaseHeldBond(bytes32 requestKey, bool toDisputer)` within 30 days.

## A problem in the contracts

They cannot be upgraded. Pause, lower the caps if that helps (`lowerCaps(uint256,uint256,uint256)` from the guardian), let
people claim and merge, settle or cancel what is open, and deploy a new set later. Do not deploy a replacement in a hurry.

## Afterwards

Tell users what happened, which markets, and what they need to do. Write down the cause and the test that would have caught
it, and add that test.
