This market is finished. You can check every line below on Arc.

:::definitions
Question | Will Bitcoin (BTC) be at or above $45,000 at 00:00 UTC on December 24, 2026?
Rule | YES if the CoinGecko USD price of BTC is at or above $45,000 at that moment. NO otherwise
Source | CoinGecko, Bitcoin price in USD
Result | **YES**
:::

:::address The market contract
0xd100145E397016da38Aa615AcfEC9A08f05b797d
:::

## What happened

:::table
Time (UTC) | Step | Proof
23 Dec, 23:45 | Trading stopped, 15 minutes before the close | Fixed in the contract
24 Dec, 00:00 | The market closed. CoinGecko price: **$47,005.33** | [CoinGecko](https://www.coingecko.com/en/coins/bitcoin)
24 Dec, 02:39 | A result was requested | [Transaction](https://explorer.testnet.arc.io/tx/0xda99ffccad77dc68e69ba9ec8657cb9bba471cac6f43bb09abf491460befff03)
24 Dec, 02:39 | YES was proposed | [Transaction](https://explorer.testnet.arc.io/tx/0x0969e82caa7460d14ef8dca71d451934a87b75970f9d7788ade8bcfe64e6f3b3)
24 Dec, 04:39 | The 2 hours to dispute ended. Nobody disputed | Fixed in the contract
25 Dec, 08:36 | The result was made final | [Transaction](https://explorer.testnet.arc.io/tx/0x679050781152f688566c65f5da19d5f709070dfc1638706e88a43a5280ffb800)
:::

## Why YES

The price at the close was $47,005.33. That is above $45,000, so the rule gives YES.

## What this example also shows

**It took too long.** The result could have been final at 04:39 on 24 December. Our team made it final by hand more than a day later. Nobody lost money, but winners had to wait. Anyone could have called `settleResolution()` in that time, and we want to be faster ourselves.

## Check it yourself

- Open the market contract on [Arc Explorer](https://explorer.testnet.arc.io/address/0xd100145E397016da38Aa615AcfEC9A08f05b797d).
- Run the short script in [Settlement in code](/docs/settlement-in-code#check-a-result-yourself).
- See more finished markets, with their proof, on [Analytics](/analytics).
