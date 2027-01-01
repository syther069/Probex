## Arc mainnet

:::security Real USDC
This contract is new and has not had an external audit. Its limits are low for that reason.
:::

One contract for every market. It holds the USDC of every match, pays the winners and keeps the results:

:::table
Exchange | [0x455C493621c1e1F787Ff966cC77b13bB052067a4](https://explorer.arc.io/address/0x455C493621c1e1F787Ff966cC77b13bB052067a4)
Source code | [src/contracts/exchange](https://github.com/syther069/Probex/blob/main/src/contracts/exchange/ProbexExchange.sol)
Record, with limits and wallets | [arc-5042-exchange-opening.json](https://github.com/syther069/Probex/blob/main/deployments/arc-5042-exchange-opening.json)
:::

How it works is on [Trading on Arc mainnet](/docs/arc-mainnet). Everything below is about testnet.

## Arc Testnet: the ones you use

:::testnet Arc Testnet, version 2.1
These contracts are live since 7 December 2026. They have not had an external audit.
:::

:::address Market factory
0x46f34037823fF79a7dcA49E0C219eb95a4d9A6B2
:::

Creates markets and keeps the list of them. It can also pause new trades.

:::address Trade router
0xBb8422502bE9160C77AfD72a865C4790A0C1EB44
:::

Buys and sells in one transaction. It never keeps USDC or shares.

:::address Settlement oracle
0xF3c02435b3d643CcEeBE29AF45A8E4679E92CE10
:::

Takes proposals, disputes and decisions.

:::address USDC on Arc
0x3600000000000000000000000000000000000000
:::

## The ones behind them

:::address Fee controller
0x40966ba84C684cf3C36cD48c8613472c42f13423
:::

:::address Category registry
0xf555b4787a6e46a0884664cbe079C7947fA840a6
:::

:::address Oracle policy registry
0x3Cebd30365cA522ee74961Fb7838451Fd1405c02
:::

:::address Market deployer
0xAd3954114552a584839FD0397765E430DFc9Bd4b
:::

:::address Pool deployer
0x1D55F3edA31E8853572E41852F00182eC045e1ef
:::

## Each testnet market has its own contracts

Every market on testnet is a separate contract with its own USDC, its own YES and NO tokens and its own pool. A problem in one market cannot take USDC from another one. You find a market's address on its page.

## Check them yourself

- The full record, with roles, limits and code hashes: [arc-5042002-v2_1.json](https://github.com/syther069/Probex/blob/main/deployments/arc-5042002-v2_1.json)
- The source code: [ArcSignalMarketV2_1.sol](https://github.com/syther069/Probex/blob/main/src/contracts/v2_1/ArcSignalMarketV2_1.sol), [ArcSignalFactoryV2_1.sol](https://github.com/syther069/Probex/blob/main/src/contracts/v2_1/ArcSignalFactoryV2_1.sol), [ArcSignalSettlementOracleV2_1.sol](https://github.com/syther069/Probex/blob/main/src/contracts/v2_1/ArcSignalSettlementOracleV2_1.sol)

The contracts cannot be upgraded. A new version means new contracts, and old markets stay as they are. The names still say ArcSignal, the old name of Probex.
