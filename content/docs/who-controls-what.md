Probex is not fully decentralized. This page lists every role in the contracts, and who holds it today.

## On Arc mainnet

One contract holds the USDC of every match. These wallets have a role in it:

:::table
Wallet | Can do | Cannot do
Operator [0x6c3D…C2F4](https://explorer.arc.io/address/0x6c3DbD20407B6e777Baa3A6C31Eb7030B74eC2F4) | Send matches of signed orders | Change your price or amount, or trade without your signature
Proposer [0xd0db…2957](https://explorer.arc.io/address/0xd0db4880e4F01A1D6064B475c7D6cc64D4992957) | Propose a result after the close | Skip the time to dispute
Pauser [0x8786…2687](https://explorer.arc.io/address/0x878655d9Aebaf655272ae9081A8B5cC742812687) | Stop new matches, lower the limits | Stop results and payouts, or take funds
Arbiter [0x53d0…1F9E](https://explorer.arc.io/address/0x53d093D7fB78B1642CB2D46Aaee040572c0D1F9E) | Decide a disputed result, within 48 hours | Act when nobody has disputed
Admin and treasury [0x1121…49a5](https://explorer.arc.io/address/0x112199Fd2F2Ec07539F2A30103e989176ec149a5) | Give roles to other wallets (a new arbiter waits 2 days), raise limits after 2 days, collect fees and lost bonds | Take the USDC of a bet, or raise the limits above 100, 250 and 1,000 USDC
:::

The arbiter and the admin are Safe wallets that need 2 of 3 signatures. All wallets belong to the Probex team. Our server also keeps the list of waiting orders and adds the markets.

:::security What is weak about this
Our team proposes the results and our team decides disputes. If we were wrong or dishonest, a wrong result could become final. The admin and the treasury are the same wallet, so whoever controls it also receives lost bonds.
:::

## The roles on Arc Testnet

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

## Who holds them on testnet

:::table
Wallet | Roles
[0x4c38…41fb](https://explorer.testnet.arc.io/address/0x4c38dC03c3A7cc731e45F3d1AE52FA78095541fb) | Market creator, operator, proposer
[0x6a9d…FC8c](https://explorer.testnet.arc.io/address/0x6a9daC65A1F05B766D448360EaE885F76391FC8c) | Arbiter, pause guardian, treasury
[0xB54F…3cCc](https://explorer.testnet.arc.io/address/0xB54F8B18c26807411B064Ea336393EdF96013cCc) | Admin: can move roles, add rules and announce fees
:::

:::security What is weak about this
All three wallets belong to the Probex team, and each one needs only a single key. The arbiter and the treasury are the **same wallet**, so the wallet that decides a dispute also receives a lost bond. This is acceptable for a test with money that has no value. It is not good enough for real money.
:::

## What could change

The limits of the mainnet contract are permanent. Higher ones would need a new contract, and this page would name it.

Sharing settlement with more than one independent party is something we are [exploring](/docs/roadmap). It is not promised.
