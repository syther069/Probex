# Mainnet overview

Probex is live on Arc mainnet (chain ID `5042`) since January 2027.

| | |
|---|---|
| Exchange | [`0x455C493621c1e1F787Ff966cC77b13bB052067a4`](https://explorer.arc.io/address/0x455C493621c1e1F787Ff966cC77b13bB052067a4) |
| First block | `39425319` |
| Record | [`arc-5042-exchange-opening.json`](../../deployments/arc-5042-exchange-opening.json) |
| Application | [theprobex.xyz](https://theprobex.xyz) |
| Limits | 50 USDC an order, 100 in one market, 250 in all markets |
| Permanent limits | 100, 250 and 1,000 USDC |
| Audit | Internal review only. No outside firm has audited the contract |

## How it is run

- Markets are added by the team with a signature of the proposer wallet.
- Matches and payouts are sent by the matching engine.
- Results are proposed by a person, from the source that the market names.
- Disputes are decided by a Safe that needs 2 of 3 signatures.
- Nothing runs on a schedule.

## Known limits

- The team proposes results and decides disputes. This is not a decentralized oracle.
- An order can wait for ever when nobody takes the other side.
- The team may offer trades itself, from the proposer wallet, so that a new market is not empty.

## Where to look in the code

| Part | Files |
|---|---|
| Contract | `src/contracts/exchange`, tests in `test/exchange` |
| Deployment, with a rehearsal | `scripts/deploy/deploy-exchange.sh`, `script/DeployProbexExchange.s.sol`, `test/exchange-deploy` |
| Matching engine | [`mainnet`](../../mainnet/README.md) |
| Pages and chain access | `src/lib/exchange`, `src/lib/networks.ts` |
