## A price is a chance

One YES and one NO share together are always worth 1 USDC, because one of them will win. So if YES costs 40 cents, NO costs about 60 cents.

The price of YES is what the market thinks the chance is. It moves when people trade.

## Try it

:::visual payout
:::

## How the pool sets the price

There is no order book. Each market has a pool that holds YES and NO shares:

```text
price of YES = NO shares in the pool ÷ (YES shares + NO shares)
```

When you buy YES, you take YES shares out of the pool, so YES gets more expensive. A pool with more USDC in it moves less.

:::important Small pools move a lot
New testnet markets start with 5 test USDC in the pool. In such a market a trade of 5 USDC moves the price a great deal. The trade preview always shows your real average price.
:::

## How a buy works inside

:::steps
Your USDC enters the market | A fee of 0.5% is taken first.
It becomes pairs | The rest turns into the same number of YES and NO shares.
The other side is swapped | If you want YES, the pool swaps your NO shares for more YES. The pool fee is 1% of this swap.
You get your shares | All of it happens in one transaction.
:::

## What you get at the end

:::table
Result | YES share | NO share
YES | 1 USDC | 0
NO | 0 | 1 USDC
Voided, no clear answer | 0.50 USDC | 0.50 USDC
:::

A void is **not a refund**. If you paid 80 cents for a share, you get 50 cents back. If you paid 20 cents, you also get 50 cents.
