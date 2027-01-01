## Fees on testnet

:::table
Fee | How much | When | Who gets it
Protocol fee | 0.5% | When USDC enters a market | Probex
Pool fee | 1% | On the part of your trade that is swapped in the pool | The market's pool
Network fee | About one cent or less | On every action | The Arc network
Claiming | Free | When you claim | Nobody
:::

Selling has no protocol fee. It has the pool fee and the network fee. The trade preview counts every fee before you confirm.

## Fees cannot surprise you

- A market keeps the fees it opened with, for its whole life.
- The contract does not allow a protocol fee above **2%** or a pool fee above **3%**.
- A new fee has to be announced on Arc at least **2 days** before, and it applies to new markets only.

## Limits on testnet

:::table
Limit | Amount
Smallest buy | 1 USDC
Largest total in one market | 10,000 USDC
Largest total in all markets | 100,000 USDC
Kept in your account for network fees | 0.05 USDC
Price protection | 2.5%
:::

Selling and claiming have no limit.

## Limits on mainnet

Much smaller, because the contract is new: 50 USDC for one order, 100 USDC in one market and 250 USDC in all markets together. The fee is 1%, paid by the newer order of a match, and there is no pool fee. More is on [Trading on Arc mainnet](/docs/arc-mainnet#the-limits).
