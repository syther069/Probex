These are exact quotes from the contracts that run on Arc Testnet today. An automatic test compares them with the source files, so this page cannot drift away from the code. Press a file name to open the full file.

## The only three answers

:::code src/contracts/v2_1/ArcSignalSettlementOracleV2_1.sol
    int256 public constant YES_PRICE = 1e18;
    int256 public constant NO_PRICE = 0;
    int256 public constant UNDETERMINED_PRICE = 5e17;
:::

Any other number is refused. `UNDETERMINED_PRICE` means no clear answer, and it voids the market.

## Asking for a result

:::code src/contracts/v2_1/ArcSignalMarketV2_1.sol
    function requestResolution() external nonReentrant returns (bytes32 requestKey) {
        _syncClosed();
        if (
            _marketState != MarketState.CLOSED || oracleState != OracleState.NONE
                || block.timestamp + liveness > voidAfter
        ) {
            revert InvalidState();
        }
:::

Anyone can call it, but only after the close, and only once.

## Proposing

:::code src/contracts/v2_1/ArcSignalSettlementOracleV2_1.sol
    function proposeOutcome(bytes32 requestKey, int256 price) external nonReentrant {
        if (msg.sender != proposer) revert Unauthorized();
        _requireValidPrice(price);
        // ...
        if (block.timestamp + r.liveness + ARBITRATION_WINDOW > IMarketStateViewV2_1(r.market).voidAfter()) {
            revert TooLateToPropose();
        }
:::

Only the proposer can call it. A proposal that leaves no time for a dispute and its decision is refused.

## Disputing

:::code src/contracts/v2_1/ArcSignalSettlementOracleV2_1.sol
    function disputeOutcome(bytes32 requestKey) external nonReentrant {
        // ...
        if (block.timestamp >= uint256(r.proposedAt) + r.liveness) revert LivenessExpired();

        r.state = RequestState.DISPUTED;
        r.disputer = msg.sender;
        if (r.bond > 0) bondToken.safeTransferFrom(msg.sender, address(this), r.bond);
:::

There is no list of allowed people here: anyone can dispute, inside the window, with the bond.

## Deciding a dispute

:::code src/contracts/v2_1/ArcSignalSettlementOracleV2_1.sol
    function arbitrate(bytes32 requestKey, int256 finalPrice) external nonReentrant {
        if (msg.sender != arbiter) revert Unauthorized();
        // ...
            if (disputerWon) {
                bondToken.safeTransfer(r.disputer, r.bond);
                emit DisputeBondRefunded(requestKey, r.disputer, r.bond);
            } else {
                bondToken.safeTransfer(treasury, r.bond);
                emit DisputeBondForfeited(requestKey, treasury, r.bond);
            }
:::

## Making it final

:::code src/contracts/v2_1/ArcSignalSettlementOracleV2_1.sol
    /// @notice Settles an undisputed proposal after liveness. Callable by anyone (including the market).
    function settle(bytes32 requestKey) external nonReentrant returns (int256 price) {
        // ...
        if (block.timestamp < uint256(r.proposedAt) + r.liveness) revert LivenessNotExpired();
:::

## Paying the winners

:::code src/contracts/v2_1/ArcSignalMarketV2_1.sol
    function redeemWinning(uint256 amount, address recipient) external nonReentrant {
        if (_marketState != MarketState.RESOLVED || amount == 0 || recipient == address(0)) revert InvalidState();
        if (outcome == BinaryOutcome.YES) yesToken.burnFromMarket(msg.sender, amount);
        else if (outcome == BinaryOutcome.NO) noToken.burnFromMarket(msg.sender, amount);
        else revert InvalidState();
        collateralLiability -= amount;
        IExposureControllerV2_1(factory).decreaseExposure(address(this), amount);
        collateral.safeTransfer(recipient, amount);
:::

One winning share is burned and 1 USDC is sent. There is no fee, no deadline and no pause check in this function.

After a void, `redeemVoided` pays half for both sides:

:::code src/contracts/v2_1/ArcSignalMarketV2_1.sol
        uint256 payout = (yesAmount + noAmount) / 2;
:::

## Check a result yourself

This reads a finished market from Arc with [viem](https://viem.sh). It needs no key and no account.

```ts
import { createPublicClient, http, parseAbi } from 'viem';

const client = createPublicClient({ transport: http('https://rpc.testnet.arc.io') });
const market = '0xd100145E397016da38Aa615AcfEC9A08f05b797d';
const abi = parseAbi([
  'function marketState() view returns (uint8)', // 0 open, 1 closed, 2 resolved, 3 voided
  'function outcome() view returns (uint8)',     // 1 YES, 2 NO, 3 no clear answer
]);

console.log(await client.readContract({ address: market, abi, functionName: 'marketState' })); // 2
console.log(await client.readContract({ address: market, abi, functionName: 'outcome' }));     // 1
```
