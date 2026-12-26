Probex is not fully decentralized. This page lists every role in the contracts, and who holds it on Arc Testnet today.

## The roles

:::table
Role | Can do | Cannot do
Market creator | Open new markets, with their first USDC | Change a market after it opens
Proposer | Propose a result after the close | Skip the time to dispute
Arbiter | Decide a disputed result, within 48 hours | Act when nobody has disputed
Pause guardian | Stop new trades, in one market or in all | Stop claims, or take funds
Operator | Close trading early on a market | Choose the result by doing so
Fee admin | Announce new fees, at least 2 days before | Go above 2% and 3%, or change open markets
Treasury | Collect protocol fees and lost bonds | Take USDC out of a market
:::

**No role can take the USDC in a market or your shares.** The contracts have no function for it.

## Who holds them today

:::table
Wallet | Roles
[0x4c38…41fb](https://explorer.testnet.arc.io/address/0x4c38dC03c3A7cc731e45F3d1AE52FA78095541fb) | Market creator, operator, proposer
[0x6a9d…FC8c](https://explorer.testnet.arc.io/address/0x6a9daC65A1F05B766D448360EaE885F76391FC8c) | Arbiter, pause guardian, treasury
[0xB54F…3cCc](https://explorer.testnet.arc.io/address/0xB54F8B18c26807411B064Ea336393EdF96013cCc) | Admin: can move roles, add rules and announce fees
:::

:::security What is weak about this
All three wallets belong to the Probex team, and each one needs only a single key. The arbiter and the treasury are the **same wallet**, so the wallet that decides a dispute also receives a lost bond. This is acceptable for a test with money that has no value. It is not good enough for real money.
:::

## What will change for mainnet

- The admin and the arbiter will be wallets that need several signatures.
- Limits will be low at first. Raising them takes 2 days of notice on Arc.
- An external audit comes before anything opens.

Sharing settlement with more than one independent party is something we are [exploring](/docs/roadmap). It is not promised.
