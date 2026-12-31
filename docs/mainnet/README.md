# Probex on Arc mainnet: guide

**Status: open.** One contract holds real USDC on Arc mainnet ([record](../../deployments/arc-5042-exchange-trial.json)), with permanent limits of 10 USDC an order, 25 in a market and 50 in all markets. There has been no external audit. Closing it is a
reviewed code change of `status` in [`src/lib/networks.ts`](../../src/lib/networks.ts); pausing new matches is a button in the owner's console and works at once.

| Read this | For |
|---|---|
| [exchange-runbook.md](exchange-runbook.md) | The owner: from new wallets to a private trial, step by step, with the costs |
| [exchange-emergency.md](exchange-emergency.md) | The owner: stop everything, a stolen key, something is down, going back |
| [hosting.md](hosting.md) | Where the server and its database run, and why |
| [private-trial.md](private-trial.md) | How the trial stays closed to others |
| [claim-from-the-contract.md](claim-from-the-contract.md) | Anyone: get your money out when the website is down |

## Two networks, one site

| | Arc Testnet (5042002) | Arc mainnet (5042) |
|---|---|---|
| Open today | Yes | Yes, with low limits |
| Money | Test USDC, no value | Real USDC |
| Markets | A contract for each, version 2.1 | Records of the server. One contract, [`ProbexExchange`](../../src/contracts/exchange), holds the USDC of every bet |
| Who trades with whom | Everybody with a pool | Two people whose orders match |
| Users' USDC | In the pool after a trade | In their own wallet until an order matches |
| Fee | See the site | 1%, paid by the newer order of a match |
| Who proposes a result | The owner | The owner |
| Who can dispute it | Anyone, with a bond | Anyone, with a bond, for at least 24 hours |
| Who decides a dispute | The arbiter wallet | The arbiter Safe, at least 2 signatures |
| Payout | People claim it | It is sent to every holder |

Nothing runs on a schedule on either network. The owner settles markets by hand in the console.

## Known limits

- Probex proposes results, and a Safe of Probex decides disputes. Whoever holds the arbiter or the admin Safe could decide wrongly. This is not a decentralized oracle.
- An order can wait for ever when nobody takes the other side.
- Passkey accounts are not built for mainnet.

## Where to look in the code

| Part | Files |
|---|---|
| The contract and its tests | `src/contracts/exchange`, `test/exchange` |
| Putting it on Arc, with a practice run | `scripts/deploy/deploy-exchange.sh`, `script/DeployProbexExchange.s.sol`, `test/exchange-deploy` |
| The server, its tables and its container | `mainnet/`, `mainnet/server/migrations`, `mainnet/deploy` |
| The pages | `src/lib/exchange`, `src/lib/networks.ts` |

## The earlier plan: version 3

Version 3 had one contract with a pool for each market, with 0 or 10 to 100 USDC of seed. It was never deployed and is not used. Its papers stay for as long as its code does:
[launch-runbook.md](launch-runbook.md), [incident-runbook.md](incident-runbook.md) and [the page for users](../../content/docs/arc-mainnet.md), which must be rewritten before the opening.
