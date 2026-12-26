Probex uses Arc as its chain, USDC as its only money, and Circle's kits for sign-in and for moving USDC.

:::visual flow-circle
:::

## What we use

:::table
Tool | What Probex uses it for | Status
[Arc](https://docs.arc.io) | The chain that holds every market, trade, result and payout | {Live}
[USDC on Arc](https://docs.arc.io/arc/references/gas-and-fees) | Trades, payouts, dispute bonds and network fees | {Live}
[Circle Modular Wallets](https://developers.circle.com/wallets/modular) | Passkey sign-in and smart accounts. Approve and buy in one confirmation | {Live}
[Circle Bridge Kit](https://docs.arc.io/app-kit/bridge) | Moving USDC to Arc from Ethereum, Base and Arbitrum test networks | {Live}
[CCTP](https://developers.circle.com/cctp) | Circle's transfer method behind Bridge Kit | {Live}
[Circle Faucet](https://faucet.circle.com) | Free test USDC | {In use}
[Circle Console](https://console.circle.com) | The client key and the passkey domain | {In use}
[Arc Explorer](https://explorer.testnet.arc.io) | A public page for every transaction and contract | {In use}
Arc public RPC | Reading markets and sending transactions | {In use}
:::

## The SDKs in our code

:::table
Package | Version | What it does here
`@circle-fin/modular-wallets-core` | 1.0.16 | Creates the passkey, the smart account and its transactions
`@circle-fin/bridge-kit` | 1.15 | Estimates, starts and retries a USDC transfer
`@circle-fin/adapter-viem-v2` | 1.19 | Connects your browser wallet to Bridge Kit
:::

The code that uses them is open: [circle.ts](https://github.com/syther069/Probex/blob/main/src/lib/account/circle.ts) for accounts and [circle-app-kit.ts](https://github.com/syther069/Probex/blob/main/src/lib/circle-app-kit.ts) for the bridge.

## Two examples from the code

A passkey account sends its own transactions through Circle's bundler and pays its own small fee in USDC:

:::code src/lib/account/circle.ts
export async function accountFromPasskey(c: PasskeyCredential): Promise<ProbexSmartAccount> {
  const handle = await toCircleSmartAccount({
    client: circleClient(),
    owner: toWebAuthnAccount({ credential: c as any }) as any,
  });
:::

Someone new to Arc has no USDC for the fee of their first transfer. Circle's forwarder solves that:

:::code src/lib/circle-app-kit.ts
      // Arc uses USDC for gas. Forwarding lets a new Arc wallet receive its
      // first USDC without already needing USDC to submit the destination mint.
      useForwarder: true,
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

So that nobody assumes it: we do not use Gas Station or another paymaster, Gateway, wallets held by Circle, or EURC. You pay your own network fee.

:::technical Independent project
Probex is not made, checked or endorsed by Circle or Arc.
:::
