Settlement is how a market gets its final answer. **The AI does not decide it, X does not decide it, and the price does not decide it.** The official source named in the market does.

:::visual flow-settlement
:::

## The three possible answers

:::table
Answer | YES share pays | NO share pays
YES | 1 USDC | 0
NO | 0 | 1 USDC
No clear answer | 0.50 USDC | 0.50 USDC
:::

The contract accepts nothing else.

## Who can do what

:::table
Step | Who can do it | Today
Ask for a result | Anyone, after the close | Our team
Propose the result | Only the proposer | Our team
Dispute it | **Anyone**, with a bond | Anyone
Decide a dispute | Only the arbiter | Our team
Make it final | Anyone, when the time is over | Our team
Claim | Every winner | You
:::

:::security This is not a decentralized oracle
Our team is both the proposer and the arbiter today. A wrong result that nobody disputes in time becomes final. What protects you is that every step is public, takes a fixed time, and can be challenged by anyone.
:::

## How long it takes

:::visual timeline
:::

A person proposes each result and makes it final. So the real time is often longer than the shortest one.

## Read more

:::cards
/docs/price-markets | Price markets | How a crypto price becomes YES or NO.
/docs/event-markets | Event markets and sources | Which pages count, and how we read them.
/docs/disputes-and-voids | Disputes and voided markets | How to challenge a result.
/docs/settlement-in-code | Settlement in code | The real contract code.
/docs/settlement-example | A real settlement | One finished market, with its transactions.
:::
