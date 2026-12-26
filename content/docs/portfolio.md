Your [Portfolio](/portfolio) shows what you hold, what you can claim and what you did before.

## Four numbers at the top

:::definitions
Positions value | What your YES and NO shares are worth at the price now
Cash | The USDC in your account
Profit and loss | What you got back and still hold, minus what you paid
Ready to claim | USDC that finished markets owe you
:::

## Claim

:::steps
Wait for the final result | A market must be final, so its time to dispute must be over.
Press Claim | It is one transaction. If you won in several markets, press **Claim all**.
Get your USDC | The contract pays your account directly.
:::

**There is no deadline.** A claim waits in the contract until you take it. Claiming is free, apart from the network fee.

## History

History lists every market you traded: your buys, sales and claims, how it ended, and a link to each transaction on Arc Explorer. Your trades show at once, and the site then checks them against Arc.

If it says "unknown", some shares reached your account without a trade we could read, for example as a transfer. We do not guess the price.

## If your wallet traded before

A Probex account has its own address, also when you sign in with a wallet. Shares that you bought directly with the wallet stay in the wallet. Your Portfolio shows them in a separate part called **In your wallet**. You can claim them there, and sell them on the page of the market. The USDC goes to the wallet, not to your Probex account.

## You do not need this website to claim

Claims are made on the contract itself. If this site is ever offline, you can call `redeemWinning` or `redeemVoided` with any wallet. See the [contract reference](/docs/contract-reference#claiming).
