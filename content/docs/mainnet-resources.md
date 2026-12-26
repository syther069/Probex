Arc is Circle's blockchain. It works like Ethereum for wallets and contracts, but network fees are paid in USDC.

## Settings

:::table
 | Arc Testnet | Arc mainnet
Chain ID | 5042002 | 5042
RPC | `https://rpc.testnet.arc.io` | `https://rpc.mainnet.arc.io`
Explorer | [explorer.testnet.arc.io](https://explorer.testnet.arc.io) | [explorer.arc.io](https://explorer.arc.io)
USDC | Free, no value | Real money
Probex | Live | Not open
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
[Contract addresses](https://docs.arc.io/arc/references/contract-addresses) | Official USDC and CCTP contracts
[Gas and fees](https://docs.arc.io/arc/references/gas-and-fees) | How fees in USDC work
[Arc Portal](https://portal.arc.io) | Moving USDC to Arc mainnet
[status.arc.io](https://status.arc.io) | Is the network working?
[faucet.circle.com](https://faucet.circle.com) | Free test USDC
:::

## CCTP on Arc mainnet

:::definitions
CCTP domain | 26
TokenMessengerV2 | `0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d`
MessageTransmitterV2 | `0x81D40F21F12A8F0E3252Bccb954D722d4c464B64`
:::

## Probex on Arc mainnet

Probex is not open on Arc mainnet. Its mainnet contracts have not had an external audit and are not deployed yet.

:::security An older set of contracts exists there
It is from before. It is paused or empty, and Probex does not use it. **Do not send funds to it.**
:::

[Trading on Arc mainnet](/docs/arc-mainnet) explains how it will work.
