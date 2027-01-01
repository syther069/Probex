# Probex: prediction markets with a second opinion

**Version 2.0, January 2027**

## Abstract

Probex is a prediction market on Arc, settled in USDC. People trade YES or NO on real-world events at prices they choose. Beside the market price, Probex shows a forecast made by several AI agents from the same public evidence, and keeps a record of which was closer. One contract holds the USDC of every match, orders are signatures that leave funds in the trader's wallet until they are matched, and every result can be disputed before it is final.

This paper describes what runs today. It also says where users have to trust the team.

## 1. The problem

A market price is a good summary of what traders believe. It has two weaknesses. In a small market it can rest on very few trades, and it gives no reasons. An AI model can read a large amount of evidence and explain itself, but it can be confidently wrong, and nobody loses money when it is.

The two fail in different ways. So the distance between them is useful: where they agree, both are easier to believe, and where they differ, there is something to look at.

## 2. Markets

A market asks one question with a clear end. It names:

- a rule that says when YES and when NO wins
- one official source
- what happens when the source has no clear answer
- when trading ends, when the result can be proposed, and when the market can be cancelled

The market's ID is the hash of all of it. The contract knows a market only by this hash, so its terms cannot change after the first signature. Probex avoids questions that one company or a few insiders can decide or already know.

## 3. Trading

### 3.1 Tokens

For every pair of one YES and one NO token, the contract holds 1 USDC. A winning token pays 1 USDC and a losing one nothing. The price in cents can be read as a chance: YES at 60 cents means about 60%.

### 3.2 Orders

An order is an EIP-712 signature with a price, an amount, an expiry and the highest fee the trader accepts. USDC stays in the wallet until the order is matched. A trader can cancel an order for free through the engine, or on Arc without it.

### 3.3 Matching

The newer order meets the waiting orders with the best price for it, and the oldest first when prices are equal. It trades at the price of the waiting order.

- A buyer of YES and a buyer of NO together pay 1 USDC and create a pair.
- A buyer and a seller of the same token exchange it.
- A seller of YES and a seller of NO give up a pair and share its 1 USDC.

There is no pool and no market maker in the contract. An order can wait for ever when nobody takes the other side. The team may place orders itself, so that a new market is not empty.

### 3.4 Fee

The newer order pays 1% of the USDC it pays or receives. The waiting order pays nothing. A market keeps the fee it opened with, and the contract does not allow more than 2%.

## 4. Settlement

1. After the close, the proposer records the result from the named source.
2. For at least 24 hours anyone can dispute it with a bond.
3. Without a dispute the result becomes final. With one, the arbiter decides after the window. The bond comes back when the decision differs from the proposal.
4. Winners are paid to their wallets. Anyone can start this payout.

A market without a result by its cancel time can be cancelled by anyone. Every token then pays 0.50 USDC, which can be less than was paid for it.

## 5. The forecast

One research step collects dated evidence from the web and X. Several agents read the same evidence with different instructions: how often such events happen, what the latest facts say, and what speaks against it. Each gives a chance of YES, a range and its reasons. The published forecast is the middle of their answers.

The agents never see the market price. They use two model families and share one set of evidence, so they are not fully independent. A forecast never sets a price and never decides a result. Every forecast stays on record, also when it was wrong.

## 6. Trust

Probex is not fully decentralized. Users trust the team in these points:

| Point | What limits it |
|---|---|
| The team proposes results | Anyone can dispute them for at least 24 hours |
| The team decides disputes | The arbiter needs 2 of 3 signatures and cannot act before the dispute window ends |
| The team runs the matching engine | The engine cannot change an order or trade without a signature |
| The team can pause matching | Results, payouts and cancelling go on |
| The contract can have a bug | Low limits, and no upgrade that could add one later |

No outside firm has audited the contract yet. That is why all markets together can hold 250 USDC today and never more than 1,000 in this contract.

## 7. What comes next

Two things come first. A quoting engine, run by the team with a fixed limit for losses, will keep YES and NO orders open in the markets. An API will let apps and AI agents read markets and place orders that their owner's wallet signs.

After that, price markets can settle by themselves from a price feed on Arc, while all other markets keep a proposer and time to dispute. Markets with many answers follow the same principle as YES and NO.

No limit goes above 1,000 USDC before an external audit of the contract.

## References

- [Architecture](https://github.com/syther069/Probex/blob/main/docs/architecture.md)
- [Contract source](https://github.com/syther069/Probex/tree/main/src/contracts/exchange)
- [Who controls what](https://theprobex.xyz/docs/who-controls-what)
- [Trading on Arc mainnet](https://theprobex.xyz/docs/arc-mainnet)

*Nothing in this paper is financial advice or an offer to invest. Probex has no token.*
