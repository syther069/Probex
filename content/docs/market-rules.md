Every market carries its own rule. This page shows how to read it, and what happens when things do not go to plan.

## The six parts

:::definitions
Question | What people trade on. It is short, so it does not hold every detail
Rule | The exact words that make the answer YES or NO
Source | The one official publisher that gives the answer
Address | The page of that source
Deadline | The last moment that counts
If unclear | What happens when the source gives no clear answer
:::

You find them on the market page. If the question and the rule seem to say different things, **the rule counts**.

## A real market, line by line

This one is about a number published every month in the United States.

:::table
Part | What it says | Why it is there
Question | Did the US add 50,000 or more jobs in December 2026? | One number, one month
Rule | YES if the **first release** for December 2026 reports that total nonfarm payroll employment rose by 50,000 **or more**. NO otherwise. **Later revisions do not count.** | The number is often changed in later months. Only the first one decides
Source | US Bureau of Labor Statistics | It publishes the number itself
If unclear | The market is cancelled and every token pays 0.50 USDC | Nobody has to guess
:::

Exactly 50,000 is YES, because the rule says "or more".

## Unusual cases

These answers are for event markets, and come from our public rules file. The rule of a single market can be stricter, and then it counts.

:::table
What happens | What we do
The source publishes late | We wait, up to 7 days after the deadline
The source publishes early | We can close trading early, then propose the result
The source works, but does not show that it happened | NO
An event is postponed past the deadline | NO, unless the market's own rule says something else
The source is gone, contradicts itself, or cannot be used with the rule | No clear answer. Every share pays 0.50 USDC. This is not a refund of what you paid
The source corrects itself after the result is final | The result stays. A final result cannot be changed
:::

Times are in UTC, unless the rule names another zone.

## Word Watch markets

These ask whether an exact word is in an official document.

- Capital letters do not matter. The word itself must match exactly.
- The rule names the document, and which version counts if there are several.
- A post on social media never counts.

## If we made a mistake

We cannot edit an open market. If a rule turns out to be broken, we can stop trading early and propose "no clear answer". Anyone can dispute that too.

Did you find a mistake? Please tell us on the [Support](/support) page.

## The public files

- [Rules for event markets](/oracle-rules-event-v2.json), for markets made since 25 December 2026
- [How we choose markets](/docs/how-we-choose-markets), for what a question must pass before it opens
