Probex uses Arc as its chain, USDC as its only money, and Circle's Modular Wallets for sign-in.

:::visual flow-circle
:::

## What we use

:::table
Tool | What Probex uses it for | Status
[Arc](https://docs.arc.io) | The chain that holds every market, trade, result and payout | {Live}
[USDC on Arc](https://docs.arc.io/arc/references/gas-and-fees) | Trades, payouts, dispute bonds and network fees | {Live}
[Circle Modular Wallets](https://developers.circle.com/wallets/modular) | Passkey sign-in and smart accounts. Approve and buy in one confirmation | {Live}
[Circle Faucet](https://faucet.circle.com) | Free test USDC | {In use}
[Circle Console](https://console.circle.com) | The client key and the passkey domain | {In use}
[Arc Explorer](https://explorer.testnet.arc.io) | A public page for every transaction and contract | {In use}
Arc public RPC | Reading markets and sending transactions | {In use}
:::

## The SDK in our code

:::table
Package | Version | What it does here
`@circle-fin/modular-wallets-core` | 1.0.16 | Creates the passkey, the smart account and its transactions
:::

The code that uses it is open: [circle.ts](https://github.com/syther069/Probex/blob/main/src/lib/account/circle.ts).

## An example from the code

A passkey account sends its own transactions through Circle's bundler and pays its own small fee in USDC:

:::code src/lib/account/circle.ts
export async function accountFromPasskey(c: PasskeyCredential): Promise<ProbexSmartAccount> {
  const handle = await toCircleSmartAccount({
    client: circleClient(),
    owner: toWebAuthnAccount({ credential: c as any }) as any,
  });
:::

## Why Arc

- **One money.** Fees are in USDC, so nobody has to buy a second token first.
- **Small, steady fees.** A trade costs about one cent or less in network fees.
- **Fast and final.** A trade is final in about a second, so the page can show it right away.

## Resources we used

- [Arc documentation](https://docs.arc.io) and [Arc contract addresses](https://docs.arc.io/arc/references/contract-addresses)
- [Circle developer documentation](https://developers.circle.com)
- [Circle's open skills for AI coding tools](https://github.com/circlefin/skills), and Circle's documentation connector

## What we do not use

So that nobody assumes it: we do not use Gas Station or another paymaster, Gateway, wallets held by Circle, or EURC. Probex also has no tool of its own to move USDC between blockchains. You pay your own network fee.

:::technical Independent project
Probex is not made, checked or endorsed by Circle or Arc.
:::
