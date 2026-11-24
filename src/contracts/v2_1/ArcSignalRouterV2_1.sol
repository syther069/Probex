// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ArcSignalMarketV2_1} from "./ArcSignalMarketV2_1.sol";
import {PredictionMarketAMMV2_1} from "./PredictionMarketAMMV2_1.sol";

interface IMarketRegistryRouterV2_1 {
    function isRegisteredMarket(address market) external view returns (bool);
}

/// @dev EIP-3009 as implemented by Arc's USDC (EIP-712 domain name "USDC", version "2").
interface IUSDCReceiveWithAuthorization {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @notice ArcSignal V2.1 router (rebuild plan Phase 4). Buys or sells a YES/NO position in one transaction with a
/// deadline and a minimum output, instead of approve → mint → approve → swap. The protocol fee is the market's USDC
/// mint fee. The router never holds a balance between calls: leftovers go back to the caller.
contract ArcSignalRouterV2_1 is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant BPS = 10_000;

    IERC20 public immutable usdc;
    IMarketRegistryRouterV2_1 public immutable factory;

    struct Authorization {
        uint256 validAfter;
        uint256 validBefore;
        bytes32 nonce;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    error InvalidConfiguration();
    error Expired();
    error UnregisteredMarket();
    error InvalidAmount();
    error SlippageExceeded();

    event Bought(
        address indexed market, address indexed payer, address indexed recipient, bool yes, uint256 usdcIn, uint256 pairs, uint256 tokensOut
    );
    event Sold(
        address indexed market, address indexed seller, address indexed recipient, bool yes, uint256 tokensIn, uint256 usdcOut
    );

    constructor(address usdc_, address factory_) {
        if (usdc_ == address(0) || factory_ == address(0)) revert InvalidConfiguration();
        usdc = IERC20(usdc_);
        factory = IMarketRegistryRouterV2_1(factory_);
    }

    /// @notice Pairs minted for `usdcIn` (after the market's USDC fee) and the tokens a buy would deliver.
    function quoteBuy(address market, bool buyYes, uint256 usdcIn) public view returns (uint256 pairs, uint256 tokensOut) {
        ArcSignalMarketV2_1 m = ArcSignalMarketV2_1(market);
        pairs = usdcIn * BPS / (BPS + m.protocolFeeBps());
        if (pairs == 0) return (0, 0);
        // Swap all of the unwanted side for the wanted one. Minting does not move the AMM's reserves.
        tokensOut = pairs + PredictionMarketAMMV2_1(m.amm()).quoteExactInput(!buyYes, pairs);
    }

    function buy(address market, bool buyYes, uint256 usdcIn, uint256 minTokensOut, uint256 deadline, address recipient)
        external
        nonReentrant
        returns (uint256 tokensOut)
    {
        _checkCommon(market, deadline, usdcIn, recipient);
        usdc.safeTransferFrom(msg.sender, address(this), usdcIn);
        tokensOut = _buy(market, buyYes, usdcIn, minTokensOut, recipient);
    }

    /// @notice Buy with one EIP-3009 signature instead of an approval. The payer is always msg.sender, so a signature
    /// seen in the mempool cannot be spent by anyone else.
    function buyWithAuthorization(
        address market,
        bool buyYes,
        uint256 usdcIn,
        uint256 minTokensOut,
        uint256 deadline,
        address recipient,
        Authorization calldata auth
    ) external nonReentrant returns (uint256 tokensOut) {
        _checkCommon(market, deadline, usdcIn, recipient);
        IUSDCReceiveWithAuthorization(address(usdc)).receiveWithAuthorization(
            msg.sender, address(this), usdcIn, auth.validAfter, auth.validBefore, auth.nonce, auth.v, auth.r, auth.s
        );
        tokensOut = _buy(market, buyYes, usdcIn, minTokensOut, recipient);
    }

    /// @notice Sells `tokensIn` of one side for USDC: swaps `swapAmount` of it for the other side (computed off chain,
    /// the smallest swap that makes equal pairs), merges the pairs into USDC for `recipient`, and returns any leftover
    /// outcome tokens to the caller.
    function sell(
        address market,
        bool isYes,
        uint256 tokensIn,
        uint256 swapAmount,
        uint256 minUsdcOut,
        uint256 deadline,
        address recipient
    ) external nonReentrant returns (uint256 usdcOut) {
        _checkCommon(market, deadline, tokensIn, recipient);
        if (swapAmount == 0 || swapAmount >= tokensIn) revert InvalidAmount();
        usdcOut = _sell(ArcSignalMarketV2_1(market), isYes, tokensIn, swapAmount, minUsdcOut, recipient);
        emit Sold(market, msg.sender, recipient, isYes, tokensIn, usdcOut);
    }

    function _sell(
        ArcSignalMarketV2_1 m,
        bool isYes,
        uint256 tokensIn,
        uint256 swapAmount,
        uint256 minUsdcOut,
        address recipient
    ) private returns (uint256 usdcOut) {
        IERC20 held = IERC20(address(isYes ? m.yesToken() : m.noToken()));
        held.safeTransferFrom(msg.sender, address(this), tokensIn);
        uint256 received = _swapAll(m, isYes, held, swapAmount);
        uint256 kept = tokensIn - swapAmount;
        usdcOut = kept < received ? kept : received;
        if (usdcOut == 0 || usdcOut < minUsdcOut) revert SlippageExceeded();
        m.redeemPairs(usdcOut, recipient);
        if (kept > usdcOut) held.safeTransfer(msg.sender, kept - usdcOut);
        if (received > usdcOut) {
            IERC20(address(isYes ? m.noToken() : m.yesToken())).safeTransfer(msg.sender, received - usdcOut);
        }
    }

    /// @dev Swaps `amount` of `tokenIn` (YES when `yesForNo`) for the other side, to this router.
    function _swapAll(ArcSignalMarketV2_1 m, bool yesForNo, IERC20 tokenIn, uint256 amount) private returns (uint256) {
        PredictionMarketAMMV2_1 amm = PredictionMarketAMMV2_1(m.amm());
        tokenIn.forceApprove(address(amm), amount);
        return yesForNo ? amm.swapExactYesForNo(amount, 0, address(this)) : amm.swapExactNoForYes(amount, 0, address(this));
    }

    function _checkCommon(address market, uint256 deadline, uint256 amount, address recipient) private view {
        if (block.timestamp > deadline) revert Expired();
        if (!factory.isRegisteredMarket(market)) revert UnregisteredMarket();
        if (amount == 0 || recipient == address(0)) revert InvalidAmount();
    }

    function _buy(address market, bool buyYes, uint256 usdcIn, uint256 minTokensOut, address recipient)
        private
        returns (uint256 tokensOut)
    {
        ArcSignalMarketV2_1 m = ArcSignalMarketV2_1(market);
        uint256 pairs = usdcIn * BPS / (BPS + m.protocolFeeBps());
        if (pairs == 0) revert InvalidAmount();
        uint256 cost = pairs + m.protocolFeeFor(pairs);

        usdc.forceApprove(market, cost);
        m.mintPositions(pairs, address(this));

        IERC20 unwanted = IERC20(address(buyYes ? m.noToken() : m.yesToken()));
        uint256 swapped = _swapAll(m, !buyYes, unwanted, pairs);
        tokensOut = pairs + swapped;
        if (tokensOut < minTokensOut) revert SlippageExceeded();
        IERC20(address(buyYes ? m.yesToken() : m.noToken())).safeTransfer(recipient, tokensOut);

        if (usdcIn > cost) usdc.safeTransfer(msg.sender, usdcIn - cost);
        emit Bought(market, msg.sender, recipient, buyYes, usdcIn, pairs, tokensOut);
    }
}
