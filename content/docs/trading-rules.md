## Amounts

:::table
Rule | On testnet | Enforced by
Smallest buy | 1 USDC | {Website}
Largest total in one market | 10,000 USDC | {Contract}
Price protection | 2.5% | {Website} It sets a least amount, and the contract stops the trade below it
Selling and claiming | No limit | {Contract}
:::

What a trade costs is on [Fees and limits](/docs/fees-and-limits). Mainnet has much lower limits: see [Trading on Arc mainnet](/docs/arc-mainnet#the-limits).

## When trading stops

:::definitions
Event markets | 60 minutes before the deadline
Price markets | 15 minutes before the closing time
Earlier | When the answer is already public, we can close a market at once
:::

After that nobody can buy or sell. You keep your shares until the result.

## A trade is final

- Nobody can cancel or reverse a trade, also not our team.
- You can sell your shares while trading is open. The price may be lower than the one you paid.
- If the price moves more than your protection allows, the trade stops and you keep your USDC.
- A trade that fails on Arc can still cost the small network fee.

## Pauses

A pause stops buying and selling, in one market or in all. We use it when something looks wrong.

:::implemented A pause never stops a claim
What a finished market owes you can always be claimed. There is no deadline.
:::

A pause does not move the deadline of a market. Trading can stay closed until the result, so do not count on being able to sell.

## The price can be bad

Every trade is against the pool of the market. A large trade in a small market moves the price a lot. The preview shows your average price and the least you will get. If it does not look right, do not confirm.
