Arc is Circle's blockchain. It works like Ethereum for wallets and contracts, but network fees are paid in USDC.

## Settings

:::table
 | Arc Testnet | Arc mainnet
Chain ID | 5042002 | 5042
RPC | `https://rpc.testnet.arc.io` | `https://rpc.mainnet.arc.io`
Explorer | [explorer.testnet.arc.io](https://explorer.testnet.arc.io) | [explorer.arc.io](https://explorer.arc.io)
USDC | Free, no value | Real money
Probex | Live | Live, with low limits
:::

## USDC on Arc

:::address USDC, the same address on both networks
0x3600000000000000000000000000000000000000
:::

:::important One balance, two views
As a token, USDC has 6 decimals. For network fees, the same balance is counted with 18 decimals. It is one balance, not two. Use the 6-decimal view for amounts, and never add the two together.
:::

## Official Arc links

:::table
Link | What it is for
[docs.arc.io](https://docs.arc.io) | Developer and network guides
[Connect to Arc](https://docs.arc.io/arc/references/connect-to-arc) | Adding Arc to a wallet
[Contract addresses](https://docs.arc.io/arc/references/contract-addresses) | Official contract addresses, such as USDC
[Gas and fees](https://docs.arc.io/arc/references/gas-and-fees) | How fees in USDC work
[Arc Portal](https://portal.arc.io) | Moving USDC to Arc mainnet
[status.arc.io](https://status.arc.io) | Is the network working?
[faucet.circle.com](https://faucet.circle.com) | Free test USDC
:::

## Probex on Arc mainnet

Probex uses one contract on Arc mainnet, and its address is on [Contracts and addresses](/docs/contracts#arc-mainnet). It has not had an external audit.

:::security An older set of contracts exists there
It is from before. It is paused or empty, and Probex does not use it. **Do not send funds to it.** Never send USDC to a contract by hand: orders are signed on the site.
:::

[Trading on Arc mainnet](/docs/arc-mainnet) explains how it works, and what you can lose.
