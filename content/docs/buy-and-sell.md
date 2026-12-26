## Buy

:::steps
Choose a side | YES if you think it will happen, NO if you think it will not.
Enter an amount | At least 1 USDC.
Read the preview | It shows the shares, the average price with fees, and the least you will get.
Confirm | With a Probex account it is one confirmation.
:::

## What the numbers mean

:::definitions
Price | What one share costs now, and about how likely the market thinks it is
Average price | What you really pay for each share, with every fee counted
Price impact | How far your own trade moves the price. It is larger in a small market
Least you will get | The trade is cancelled if you would get less than this
:::

:::important Look at the average price
Markets are small on testnet. A large trade in a small market can cost much more per share than the price you see first. The preview shows it before you confirm.
:::

## Sell

You can sell until trading stops. You sell to the pool, not to another person, so you do not have to wait.

Your shares are partly swapped so that you hold the same number of YES and NO, and each pair is turned back into 1 USDC. This happens in one transaction. A tiny rest of one side can stay in your account.

## Price protection

A trade stops by itself if the price moves more than **2.5%** between your preview and your confirmation. You keep your USDC and only pay the network fee.

## When trading stops

:::definitions
Price markets | 15 minutes before the close
Event markets | 60 minutes before the deadline
:::

An event market can close earlier if the source publishes the answer before the deadline. That way nobody trades on a known answer.
