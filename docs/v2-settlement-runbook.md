# V2 settlement on Arc mainnet: switch-on runbook

> **Nothing runs on a schedule (since 2026-12-23).** The GitHub workflows that called `index*`, `maintain-v2`, `settle-v2` and
> the other `/api/cron` routes are removed. The owner settles from the console's Settlement page: Request resolution, Propose
> (a price market reads CoinGecko's price at its close), then Finalize after the dispute window. "Update site" on the same page
> brings the public pages up to the chain. The routes still exist and can be called by hand with their secret.

> **Careful with the `batch…` commands below.** The factory reports success even when the market refused or ran out of gas, and
> the gas that `cast` estimates by itself is too low for the market's part. Add `--gas-limit 1000000`, then read
> `marketState()` and `oracleState()` to see that it worked. The console does both for you.

Status on 2026-11-20: **not live.** The mainnet V2 oracle policy (v1) points at a plain wallet, so V2
markets cannot settle. The app refuses to create V2 markets until this runbook is complete.
No mainnet V2 markets exist yet, so nothing needs migrating.

Check readiness at any time (read-only, sends nothing):

```bash
npx tsx scripts/check-v2-settlement.mts
```

---

## 0. What you need first

| Item | Why | Notes |
|---|---|---|
| **Arbiter multisig** | Decides disputed results | A Safe (or another audited multisig contract) on Arc mainnet with at least 2 of 3 signers. The script refuses a plain wallet. |
| **Owner multisig** | Can change the proposer, arbiter or treasury | Can be the same Safe as the arbiter, or a separate one. |
| **Proposer key** | The owner console proposes results with it | A **new** key, not the admin `0x93c5…`. Fund it with a little USDC for gas. |
| **Treasury address** | Receives forfeited dispute bonds | Can be the protocol treasury. |
| **Deployer key** | Deploys the oracle and registers the policy | Must hold `ORACLE_POLICY_ADMIN_ROLE` on the registry. Today that is the admin `0x93c5…`. |

Confirm that a Safe deployment exists on Arc mainnet (chain 5042) before you start. If it doesn't, use another audited multisig contract.

## 1. Deploy the oracle and register it (policy version 2)

The factory reads the oracle from the oracle-policy registry, so **no factory redeploy is needed**. The script deactivates v1 for new markets.

```bash
export ARC_RPC_URL=https://rpc.mainnet.arc.io
export DEPLOYER_PRIVATE_KEY=0x...            # holds ORACLE_POLICY_ADMIN_ROLE
export ORACLE_POLICY_REGISTRY=0x70b84b5b24973d8388f355c03aaeebc5af788a69
export USDC_ADDRESS=0x3600000000000000000000000000000000000000
export SETTLEMENT_OWNER=0x...                # multisig
export SETTLEMENT_ARBITER=0x...              # multisig
export SETTLEMENT_PROPOSER=0x...             # address of the new proposer key
export SETTLEMENT_TREASURY=0x...
export SETTLEMENT_MIN_BOND=25000000          # 25 USDC; must be <= ARCSIGNAL_V2_DISPUTE_BOND_USDC
forge script script/RegisterSettlementOracle.s.sol --profile arc --rpc-url $ARC_RPC_URL --broadcast
```

Write down the printed oracle address and the **new policy version** (expected: 2). Add both to
`artifacts/deployments/arc-5042-v2-manifest.json`.

## 2. Production settings (Vercel)

| Variable | Value |
|---|---|
| `ARCSIGNAL_V2_ORACLE_POLICY_VERSION` | the printed version (2) |
| `ARCSIGNAL_V2_DISPUTE_BOND_USDC` | `25`, or higher |
| `SETTLEMENT_PROPOSER_PRIVATE_KEY` | the new proposer key |
| `ENABLE_V2_MAINTENANCE` | only for calling `maintain-v2` by hand; the console does not need it |
| `ENABLE_V2_SETTLEMENT` | `true`, only after step 3 says READY: lets the market job create V2 markets. Needed for calling `settle-v2` by hand; the console does not need it |
| `NEXT_PUBLIC_V2_SETTLEMENT_LIVE` | `true`: shows the settlement panel and the live wording |

`RESOLVER_PRIVATE_KEY` must still hold the factory's market-creator and resolution-operator roles, because the market job and maintain-v2 use it.

The console's settlement actions need `ENABLE_X_INTENTS_SETTLE=true`.

## 3. Verify before switching on

```bash
npx tsx scripts/check-v2-settlement.mts 2
```

Expect `"verdict": "READY…"`. That requires all of these:
- the oracle is a real contract
- the arbiter and owner are contracts
- the configured proposer key is the oracle's proposer
- the bond is at least the policy minimum

## 4. First markets checklist

1. Let the market job create one short V2 market, or one approved X-trend draft.
2. Before close, the market page shows trading and the plain resolution card.
3. After close, press **Request resolution** on the console's Settlement page.
4. Press **Propose from the closing price** (price markets) or choose the result and give its source. The market page then shows "Proposed result: YES/NO · can be disputed until …". CoinGecko keeps five-minute prices for one day, so settle a market that does not close on the hour within a day.
5. After the dispute window, press **Finalize result** in the console. Anyone can also press it on the market page.
6. Press **Update site**. A winning holder redeems 1 USDC per token from the claim section.
7. A market with no usable closing price needs a result by hand with a source. The arbiter cannot act on a request with no proposal, so either propose by hand with the proposer key or let the market void at `voidAfter` (holders redeem their collateral).

## 4b. Mirrored venue markets on V2.1 (manual proposal)
Propose these from the console too, with the venue page as the source. If the console is unavailable, propose by hand:
1. Check the venue page and `external_market_settlements` (status, `source_outcome`, `source_outcome_evidence`).
2. Read the request key: `cast call <market> "oracleRequestKey()(bytes32)" --rpc-url <rpc>`.
3. Propose with the proposer keystore (never a raw key). The price is `1e18` for YES, `0` for NO, or `5e17` for UNDETERMINED (void and refund):
   ```
   cast send <oracle> "proposeOutcome(bytes32,int256)" <requestKey> <price> --account <proposer-keystore> --rpc-url <rpc>
   ```
4. Proposals are accepted until `voidAfter - liveness - 48 h`, about 14 days after close for mirrored markets and 6 hours for crypto markets. After that the oracle reverts with `TooLateToPropose`, and the market voids at `voidAfter`.

## 4c. X Intent event markets (close early and propose)
The owner closes trading when the named source has reported, requests resolution, then proposes. On Arc testnet the console's Settlement page does this when `ENABLE_X_INTENTS_SETTLE=true`; it simulates first and asks for a passkey. If the page is unavailable, run the same steps with `cast` and the proposer keystore (never a raw key). Testnet only: chain 5042002.

`proposeOutcome` moves no funds from the proposer: the dispute bond is posted by whoever disputes, and the market pays any reward. The operator only needs a little USDC for gas (keep at least 0.05). The page still shows the market's on-chain `proposerBond` (50 USDC for the three launch markets) for information.

Set once (replace the placeholders; `<factory>` is `NEXT_PUBLIC_ARCSIGNAL_V2_1_FACTORY_ADDRESS`):
```
export RPC=<arc-testnet-rpc>
export FACTORY=<factory>
export MARKET=<market>
cast chain-id --rpc-url $RPC            # must print 5042002
cast call $MARKET "oracleAdapter()(address)" --rpc-url $RPC      # the oracle; export it as ORACLE
```
1. **Check the state.** `cast call $MARKET "marketState()(uint8)" --rpc-url $RPC` (0 open, 1 closed, 2 resolved, 3 voided) and `cast call $MARKET "oracleState()(uint8)" --rpc-url $RPC` (0 none, 1 requested, 2 proposed, 3 disputed, 4 settled).
2. **Close trading now** (only while the market is open; the sender needs the resolution operator role):
   ```
   cast send $FACTORY "batchCloseEarly(address[])" "[$MARKET]" --account <operator-keystore> --rpc-url $RPC
   ```
3. **Request resolution** (once, after close):
   ```
   cast send $FACTORY "batchRequestResolution(address[])" "[$MARKET]" --account <operator-keystore> --rpc-url $RPC
   ```
4. **Read the request key and check the window.** The key must not be all zeros. A proposal is accepted until `voidAfter - liveness - 48 h`, otherwise the oracle reverts `TooLateToPropose` and the market voids:
   ```
   cast call $MARKET "oracleRequestKey()(bytes32)" --rpc-url $RPC
   cast call $MARKET "voidAfter()(uint64)" --rpc-url $RPC
   cast call $MARKET "liveness()(uint64)" --rpc-url $RPC
   cast call $ORACLE "proposer()(address)" --rpc-url $RPC        # must be the keystore address
   ```
5. **Propose.** Price `1000000000000000000` for YES, `0` for NO, `500000000000000000` for UNDETERMINED (void and refund):
   ```
   cast send $ORACLE "proposeOutcome(bytes32,int256)" <requestKey> <price> --account <proposer-keystore> --rpc-url $RPC
   ```
6. After the 24 h dispute window, press Finalize result in the console or on the market page.

**FOMC example** (market `0x848Fb491e725653B7096C42B2e386B045bB624ff`, scheduled close 2026-12-10 23:59 UTC; the Federal Reserve statement is published 2026-12-09 about 19:00 UTC). Read the statement at federalreserve.gov, decide the answer against the market's rule, then:
```
export MARKET=0x848Fb491e725653B7096C42B2e386B045bB624ff
cast send $FACTORY "batchCloseEarly(address[])" "[$MARKET]" --account <operator-keystore> --rpc-url $RPC
cast send $FACTORY "batchRequestResolution(address[])" "[$MARKET]" --account <operator-keystore> --rpc-url $RPC
export KEY=$(cast call $MARKET "oracleRequestKey()(bytes32)" --rpc-url $RPC)
cast send $ORACLE "proposeOutcome(bytes32,int256)" $KEY <price> --account <proposer-keystore> --rpc-url $RPC
```
where `<price>` is `1000000000000000000` (YES), `0` (NO) or `500000000000000000` (void), chosen only after you have read the source. The CPI market (`0x8aEd6937c3902E7C50D3C87331EF42D0B4E73844`) and the EU market (`0x7Fac08d033391639b7F0FD45D1726588c8328986`) use the same steps with their own `MARKET`.

## 5. Rollback

All new V2 markets stop immediately if you do one of these:
- set `ENABLE_V2_SETTLEMENT=false` (the market job falls back to V1)
- or deactivate the policy: `setVersionActive(1, 2, false)` from the policy admin

Markets already created keep their oracle. Proposals, disputes and settlement continue for them through the oracle and the multisig.

## Known limits
- Nothing settles until the owner acts. A market that nobody proposes a result for voids and refunds after its void time.
- A crypto result is CoinGecko's first price in the market's window after close. A missing price needs a source by hand, never a guess.
- The arbiter has the final say on disputes. That is a trusted multisig, not a decentralized oracle.
