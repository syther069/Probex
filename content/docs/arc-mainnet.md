## Before you start

:::security Real money, new software
Trading on Arc mainnet uses **real USDC, and you can lose all of it**. The contract is new. **No outside firm has audited it**, and a bug in it can lose your money. Only use what you can afford to lose. If you want to try Probex without money, choose testnet with the button at the top of every page.
:::

Mainnet does not work like our testnet markets. There is no pool. You trade with another person: your order is matched with somebody else's. Sometimes that is us: our team can offer trades from [its own wallet](/docs/fair-play#our-own-team), so that a new market is not empty.

## The limits

The contract has low limits on purpose, because it is new:

:::table
Limit | The most
One order | 50 USDC
One market | 100 USDC, all bets in it together
All markets together | 250 USDC
:::

These are the limits from the start. Our team can lower them at once. Raising them needs two signatures and 2 days, which everybody can see on Arc, and it ends at 100 USDC for one order, 250 USDC in one market and 1,000 USDC in all markets together. Nobody can go above that, also not our team.

**When a limit is reached**, the trade box says so before you sign. A larger order is refused. When a market is full, no new pairs of YES and NO can be made in it. You can still sell, and you can still buy from somebody who sells. A buy order that finds no seller waits, and your USDC stays in your wallet. There is room again when people turn pairs back into USDC, or when a market is paid out.

The website has a few rules of its own:

:::table
Rule | Amount
Smallest buy | 0.10 USDC
Waiting orders of one wallet | 20
:::

## YES and NO

A market asks one question. You buy YES or NO tokens with USDC.

:::definitions
Winning token | Pays 1 USDC
Losing token | Pays nothing
Cancelled market | Every YES and every NO token pays 0.50 USDC
:::

The price is a chance. YES at 40 cents means about 40%. If you buy at 40 cents and YES wins, you get 1 USDC per token. If NO wins, you lose what you paid.

In a cancelled market you can get back less than you paid, because every token pays 0.50 USDC, whatever you bought it for.

## Buy

1. Connect a wallet such as MetaMask or Rabby, and switch it to Arc. Probex passkey accounts work on Arc Testnet only.
2. You need USDC on Arc. The network fee is paid with it too. How to get it there is on [Get and withdraw USDC](/docs/usdc#real-usdc-on-arc-mainnet).
3. Open a market, press **Buy YES** or **Buy NO**, and enter an amount and a price.
4. Check what you pay at most, the fee, and what you get if you are right.
5. The first time, your wallet asks for permission to use this amount of USDC. That is a small transaction. Then you sign the order, which is free.

If somebody already waits at your price or a better one, you are matched at once. If not, your order waits. **Your USDC stays in your wallet until the match.**

Before your first buy with real USDC you accept the terms and the risk once in that browser.

## Cancel an order

You can cancel an order that waits on the market's page or in your Portfolio. There are two ways:

- **Cancel** is free. You sign, and our server takes the order off its list.
- **Cancel on Arc** costs a small network fee. It holds in any case, also when our server does not answer.

A match cannot be undone.

## Sell before the end

You can sell your tokens until trading closes, if somebody wants to buy them at your price. Nobody promises that there is a buyer.

If you hold both YES and NO, one of each can be turned back into 1 USDC at any time before the result is final.

## Fees

The trading fee is **1%** of the price. Only the newer order of a match pays it. An order that waited pays none. A market keeps the fee it opened with, and the contract does not allow more than 2%.

## The result

After the market closes, our team reads the source named on the market's page and proposes the result.

- **Dispute.** Anyone can dispute a proposed result for the time shown on the market's page, which is at least 24 hours. A dispute needs a bond, which the page shows. You get it back if the final result is different from the proposed one, and lose it if it is the same.
- **Decision.** An arbiter decides a disputed result. The arbiter is a wallet that needs two signatures. It belongs to the Probex team, so this is not a decentralized oracle.
- **No dispute.** The result becomes final and cannot be changed, even if it was wrong.
- **No result in time.** Anyone can cancel the market after its cancel time.

## You get paid

You do not have to claim. When a result is final, the exchange sends the USDC to every wallet that holds winning tokens. If that does not happen, anyone can start it, without this website and without our permission. The [step-by-step commands](https://github.com/syther069/Probex/blob/main/docs/mainnet/claim-from-the-contract.md) are in the repository.

## The contract

One contract holds the USDC of every match:

:::table
Exchange | [0x455C493621c1e1F787Ff966cC77b13bB052067a4](https://explorer.arc.io/address/0x455C493621c1e1F787Ff966cC77b13bB052067a4)
Source code | [ProbexExchange.sol](https://github.com/syther069/Probex/blob/main/src/contracts/exchange/ProbexExchange.sol)
Record | [arc-5042-exchange-opening.json](https://github.com/syther069/Probex/blob/main/deployments/arc-5042-exchange-opening.json)
:::

It cannot be upgraded. Your order is signed for this address and no other. If your wallet shows a different one, do not sign.

## What can go wrong

- A bug in the contract can lose your money.
- Our team can propose a wrong result. If nobody disputes it in time, it stays.
- Your order can wait for ever, because nobody takes the other side.
- The website, our server or Arc can be down when you want to trade. The list of waiting orders is on our server. Your tokens and the USDC of every match are in the contract on Arc.
- New buys can be closed to visitors from some countries. They can still sell and cancel.

## What is not here yet

X Intents and passkey accounts are on Arc Testnet only. An [AI forecast](/docs/ai-forecast) is made for a mainnet market the same way as on testnet, and our team starts each one by hand. Where there is none, the page says so.
