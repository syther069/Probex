All amounts of USDC and shares have **6 decimals**, so `1000000` is 1 USDC. Result values have 18 decimals.

## Buying and selling

On the router:

:::code src/contracts/v2_1/ArcSignalRouterV2_1.sol
    function quoteBuy(address market, bool buyYes, uint256 usdcIn) public view returns (uint256 pairs, uint256 tokensOut) {
:::

:::code src/contracts/v2_1/ArcSignalRouterV2_1.sol
    function buy(address market, bool buyYes, uint256 usdcIn, uint256 minTokensOut, uint256 deadline, address recipient)
:::

:::definitions
buy | Approve USDC to the router first, or use `buyWithAuthorization` with one signature
sell | Swaps part of your shares and turns the pairs into USDC
minTokensOut | The least you accept. The trade is cancelled below it
deadline | A time in seconds. The trade is cancelled after it
:::

## Reading a market

:::table
Function | Gives you
`marketState()` | 0 open, 1 closed, 2 resolved, 3 voided
`outcome()` | 0 none, 1 YES, 2 NO, 3 no clear answer
`oracleState()` | 0 none, 1 requested, 2 proposed, 3 disputed, 4 settled
`closeTime()`, `tradingCutoff()` | The close, and how many seconds before it trading stops
`liveness()` | The time to dispute, in seconds
`voidAfter()` | After this time a market without a result can be voided
`protocolFeeBps()` | The protocol fee. 50 means 0.5%
`amm()`, `yesToken()`, `noToken()` | The pool and the two share tokens
`ancillaryData()` | The question, the rule and the source, as text
:::

On the factory, `marketCount()`, `marketAt(index)` and `allMarkets()` list every market.

## Settling

:::table
Function | Where | Who
`requestResolution()` | Market | Anyone, after the close
`proposeOutcome(key, price)` | Oracle | The proposer
`disputeOutcome(key)` | Oracle | Anyone, with the bond approved
`arbitrate(key, price)` | Oracle | The arbiter
`settleResolution()` | Market | Anyone, after the time to dispute
`voidExpiredMarket()` | Market | Anyone, after `voidAfter`
:::

## Claiming

:::table
Function | When | Pays
`redeemWinning(amount, recipient)` | The market is resolved | 1 USDC a winning share
`redeemVoided(yes, no, recipient)` | The market is voided | 0.50 USDC a share
`redeemPairs(amount, recipient)` | Before the result | 1 USDC for one YES and one NO together
:::

## Useful events

:::table
Event | Contract | Tells you
`MarketCreatedV2_1` | Factory | A new market
`Bought`, `Sold` | Router | A trade through the router
`Swap` | Pool | Any swap in a pool
`OutcomeProposed` | Oracle | A proposed result, and until when it can be disputed
`OutcomeDisputed` | Oracle | A dispute and its bond
`MarketResolved`, `MarketVoided` | Market | The end
`WinningsRedeemed` | Market | A claim
:::

Reading many events at once can hit the limits of Arc's public RPC. Ask for at most 10,000 blocks at a time.
