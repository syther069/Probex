## How to dispute a result

You can challenge any proposed result while its time to dispute is running. You do not need to own shares.

:::steps
Check the source | Open the page named in the market and compare it with the proposed result.
Post the bond | The market page shows the amount and a Dispute button. The bond is locked in the oracle contract.
The arbiter decides | The arbiter reads the same source and rule, and has 48 hours.
:::

## What happens to your bond

:::table
The arbiter decides | Your bond
The proposed result was wrong | You get all of it back
The proposed result was right | You lose it. It goes to the Probex treasury
Nothing within 48 hours, and the market is voided | It is held until the arbiter rules on it
:::

:::definitions
Bond on event markets | At least 50 USDC
Bond on price markets | 25 USDC in the markets we have settled so far
Reward | None. You get your bond back, but no extra payment
:::

:::security Think before you dispute
The arbiter is run by Probex today, and its wallet also receives lost bonds. That is a conflict of interest, and we say it openly. Splitting these roles is one of the ideas on our [Roadmap](/docs/roadmap).
:::

## Voided markets

A market is voided when there is no clear answer. For example, the source never published it, or it contradicts itself.

**Every share then pays 0.50 USDC, YES and NO alike.** This is not a refund:

:::table
You paid for each share | You get back | Difference
0.80 USDC | 0.50 USDC | You lose 0.30
0.50 USDC | 0.50 USDC | Even, before fees
0.20 USDC | 0.50 USDC | You gain 0.30
:::

:::important Older wording
Some older markets say "void and refunded" in their own text. The contract always pays 0.50 USDC a share, as described here.
:::

## If nobody acts

A market cannot be stuck forever. Each one has a latest time, written into it when it opens. After that time, if no result is waiting to become final, **anyone** can call `voidExpiredMarket()` and everybody can claim 0.50 USDC a share.

For an event market this is the deadline plus 7 days, the time to dispute, 48 hours for the arbiter and 2 more hours.
