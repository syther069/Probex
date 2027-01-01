# Security policy

Probex holds real USDC on Arc mainnet. We take every report seriously.

## Report a vulnerability

**Do not open a public issue.** Write to us on the [Support page](https://theprobex.xyz/support), which only our team reads, and leave a way to answer you. If the Security tab of this repository offers "Report a vulnerability", you can use that too.

Please include:

- the contract address, page or version
- the steps to reproduce it
- what you expected and what happened
- what somebody could gain or break with it

Never send a private key, a seed phrase, a password or data of other people. Please give us reasonable time to fix a problem before you publish it. Probex has no paid bug bounty today.

## In scope

| Part | Where |
|---|---|
| The exchange contract, which holds the USDC | [`0x455C493621c1e1F787Ff966cC77b13bB052067a4`](https://explorer.arc.io/address/0x455C493621c1e1F787Ff966cC77b13bB052067a4), source in `src/contracts/exchange`, record in [`deployments/arc-5042-exchange-opening.json`](deployments/arc-5042-exchange-opening.json) |
| The matching engine | `mainnet/` |
| The website and its API | [theprobex.xyz](https://theprobex.xyz), source in `src/` |

Please do not test against other people's funds or overload the service. The engine and the contract run completely on a private chain: see [mainnet/README.md](mainnet/README.md).

## Status

- The contract has been reviewed internally. It has **not had an external audit**.
- It cannot be upgraded. New matches can be paused; results, payouts and cancelling orders go on.
- Its limits bound what a bug could cost: 250 USDC in bets now, and never more than 1,000.
- [How to take out your funds without the website](docs/mainnet/claim-from-the-contract.md)

## Dependencies

`npm run audit:baseline` fails for every production advisory that has not been reviewed in `scripts/check-audit-baseline.mjs`. CI compares the identity of each advisory and not their number, so a new one cannot hide behind an unchanged count.
