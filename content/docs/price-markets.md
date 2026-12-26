A price market asks whether a coin is **at or above** a price at one exact moment, in UTC.

## The rule

:::definitions
Source | The CoinGecko price in USD
Which price | The first one at or after the closing time, and not more than 5 minutes later
YES | That price is at the target or above it
NO | That price is below the target
:::

What the price did before that moment does not matter. If Bitcoin touches the target an hour earlier and falls again, the answer is NO.

## The code that decides

This is how the app turns a price into an answer. It first refuses a price from the wrong source, for the wrong coin, or from the wrong time.

:::code src/lib/oracle-policy.ts
  const distanceFromResolution = observation.observedAt - spec.resolutionTimestamp;
  if (distanceFromResolution > spec.maxObservationDelaySeconds) {
    return {
      action: 'manual-review',
      reason: `oracle observation is ${distanceFromResolution}s from resolution time`,
    };
  }

  const questionResult = observation.price >= spec.targetPrice ? 'YES' : 'NO';
:::

## If the price is missing

We never guess. If there is no valid price in time, a person checks it by hand. If there is still no clear answer, the market is voided.

## Times

:::table
Step | Time
Trading stops | 15 minutes before the close
Result proposed | After the closing price is read, by a person
Time to dispute | 2 hours
:::

## A second price source

A check against a second source (Pyth or Chainlink, within 1%) is built but **switched off today**. So the result depends on CoinGecko alone. For real money on mainnet, two sources are planned to be compared first.
