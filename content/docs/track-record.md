A forecast is only worth something if somebody checks it afterwards. When a market is final, we compare what each side said with the real result.

## Who was right?

[Analytics](/analytics) shows it for every finished market:

:::table
Side | What we take | When
X | The share of sampled posts that expected YES | Before the market opened
The market | The price of YES after the last real trade | Before trading stopped
The AI | The middle of the last forecasts | Before trading stopped
:::

50% or more counts as YES. Then we compare it with the official result. A side with no number is left out, and so are voided markets. A market without trades has no market opinion, because the 50% it starts at is nobody's view.

**Wrong answers stay on the page.** We do not delete or hide them.

## A finer score

"Right or wrong" is rough: 51% and 99% both count as YES. So we also calculate a **Brier score** for AI forecasts:

```text
score = (forecast - result) × (forecast - result)      result is 1 for YES, 0 for NO
```

Lower is better. Say the result was YES:

:::table
Forecast | Score | Meaning
90% | 0.01 | Confident and right
50% | 0.25 | Did not say anything
20% | 0.64 | Confident and wrong
:::

[Analytics](/analytics) lists every finished market with the forecast of the AI. The same record is shown on the Markets page and on each market.

## What we can say today

**Not much yet, and we want to be honest about that.** Only a few markets have a final result. With so few, being right can be luck. We will not claim that the AI, X or the market is best until there are enough results to show it.
