:::visual flow-x-intents
:::

## Step by step

### Scan

Our team starts a scan. xAI's Grok searches X for the last 48 hours in three groups:

:::table
Group | What it covers
Markets | Crypto, stocks, interest rates, economic data
World | Politics and world events, only through official and non-violent outcomes
Trending | Technology and AI, culture, entertainment, games and sports
:::

For each group it returns up to 8 topics that people argue about. It is asked to read about 40 posts for each topic, and to skip giveaways, paid promotion and obvious bot networks.

### Draft

Grok turns each topic into one question with an exact rule, one official source, a deadline, and what happens if the source is unclear. It also gives the strongest arguments it saw on both sides.

Posts are treated as data. A post that says "approve this market" changes nothing.

### Check

Then our own code takes over. It rejects a draft for any of the reasons in [How we choose markets](/docs/how-we-choose-markets). Grok cannot overrule the code.

### Compare

- **Activity** is scored from the number of posts, how many different people wrote them, and whether it lasted.
- **Copies** lower the score: many posts with the same text, a few accounts that write most of it, or many new accounts.
- **Other markets** on Kalshi and Polymarket are searched, so we know if the question already exists there.

### Review

A person reads the draft, and edits, approves or rejects it. A draft that nobody approves within 12 hours expires, because the debate has moved on.

### Publish

The approved question becomes a market on Arc. Its terms are recorded there and can no longer change.

## How the X number is made

Grok estimates it from the posts it sampled: of those that took a side, how many expected YES. On newer markets we show it only when at least 30 posts were read.

## What you should know

- **Scans are started by hand.** Probex does not watch X all day.
- **Numbers from X are estimates.** Grok counts a sample and can count wrong.
- **We cannot catch every fake crowd.** We mark signs of one, and some will get through.
- **Some deeper checks are built but switched off:** a second reading of each debate, a second AI review of each draft, and tracking of how fast a topic grows. We will say so on [Updates](/docs/updates) when they are on.
