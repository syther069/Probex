:::visual flow-forecast
:::

## Collect evidence

One Grok search looks through the web and posts on X from the last 14 days. It writes a short report with:

- the status of the official source: has it published, and is a date set?
- the newest facts, each with its date
- a **base rate**: how often do events like this happen?
- what regulated financial markets or official surveys expect, if there is such a number

The search must return real sources. **Without sources, there is no forecast.**

For a price market, the starting point is a fresh CoinGecko price instead.

## Think in three ways

Three AI styles read the same report. They cannot search for more, so all three start from the same facts.

:::table
Style | The question it asks
Base rate | How often do events like this happen?
Inside view | What do the latest facts and the schedule say?
Red team | What is the strongest case against it?
:::

Each one writes the case for **NO first**, then the case for YES, and only then a number. AI models tend to say yes too easily, and this order works against that.

## The AI does not see the price

Our market price is never given to the AI. The evidence report may not contain prices from other prediction markets either. If the AI saw what the crowd thinks, it could simply copy it, and a second opinion would be worth nothing.

## Take the middle

The forecast is the middle one of the three numbers. One strange answer cannot pull it far. For example, 22%, 31% and 40% give a forecast of **31%**.

At 50% or more, we count the forecast as YES.

## Keep a record

Each forecast is saved with its number, reasons, sources, model and time, and a hash of all of it. A hash is like a fingerprint: if somebody changed the record later, it would no longer match.

## What you should know

:::important The three styles are not three independent experts
All three run on one model family, Grok. They can make the same mistake together. "3 of 3 agree" means less than three different people who agree.
:::

- **Its confidence is its own feeling.** It is not a proven accuracy.
- **Forecasts get old.** A number from last week does not know today's news.
- **Sources can be wrong or late,** and the AI can misread them.
