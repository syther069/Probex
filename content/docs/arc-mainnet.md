## Not open yet

:::security Real money, and closed today
Trading on Arc mainnet is not open. The contracts for it have not had an external audit and are not deployed. This page describes how it will work, so you can read it before you risk anything. Today every market runs on Arc Testnet with test USDC.
:::

## Planned markets

A market can be listed before it exists on Arc. It is then marked "Not open for trading yet". You can read its rules and ask for it with one free signature, but nobody can trade it and it has no price. If it opens, it opens with exactly the listed rules.

## YES and NO

A market asks one question. You buy YES or NO tokens with USDC.

:::definitions
Winning token | Pays 1 USDC
Losing token | Pays nothing
Cancelled market | Every YES and every NO token pays 0.50 USDC
:::

The price is what the market thinks. YES at 40 cents means about a 40% chance. If you buy at 40 cents and YES wins, you get 1 USDC per token. If NO wins, you lose what you paid.

In a cancelled market you can get back less than you paid, because every token pays 0.50 USDC, whatever you bought it for.

## Buy

1. Connect a wallet and switch it to Arc. You need USDC there. It also pays the network fee, usually about 0.01 USDC.
2. Open a market, press Buy YES or Buy NO, and enter an amount.
3. Check the page that says what you pay, about how many tokens you get, and the least you can get. If the price moves too far, the trade stops and you keep your USDC.
4. Confirm in your wallet.

One buy is from 1 to 100 USDC. One wallet can buy for 500 USDC in 24 hours. These limits are rules of this website. Selling, merging and claiming have no limit.

Before your first buy with real USDC you accept the terms and the risk once in that browser.

## Sell before the end

You can sell until trading closes, which is some time before the market itself closes. The price depends on how much liquidity the market has, so a large sale can pay much less than the price you see. Nobody promises that you can sell at a good price, or that trading is never paused.

If you hold both YES and NO, one of each can be merged into 1 USDC at any time before the result.

## The result

The operator of Probex proposes each result, by the rules on the market's page. For price markets, two independent price sources are compared first.

- **Dispute.** Anyone can dispute a proposed result for 24 hours. A dispute needs a bond, which the market's page shows. You get it back if the final result is different from the proposed one, and lose it if it is the same.
- **Decision.** An arbiter decides a disputed result. The arbiter is a wallet that needs several signatures. It is chosen by Probex, so this is not a decentralized oracle.
- **No dispute.** The result becomes final and cannot be changed, even if it was wrong.
- **No result in time.** The market can be cancelled, by anyone, after its cancel time.

## Claim

Open Portfolio and press Claim, or Claim all. Each market is one transaction in your wallet. There is no deadline: a claim waits in the contract until you take it.

Claims do not need this website. With the market's address, a wallet can call `redeemWinning` or `redeemVoided` on the contract itself. The [step-by-step commands](https://github.com/syther069/Probex/blob/main/docs/mainnet/claim-from-the-contract.md) are in the repository.

## Limits in the contracts

At launch a market can hold at most 1,000 USDC, and all markets together at most 10,000 USDC. Raising these takes 2 days' notice on chain, and never goes above a maximum fixed when the contracts are deployed.

## What can go wrong

- A bug in the contracts can lose your money, also after an audit.
- The operator can propose a wrong result. If nobody disputes it in time, it stays.
- A market can be thin, so that you cannot sell for a fair price.
- The website, our servers or Arc can be down when you want to trade.
- Buying can be closed to visitors from some countries. They can still sell and claim.

Only use money you can afford to lose.
