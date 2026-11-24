// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ArcSignalMarketV2_1} from "../../src/contracts/v2_1/ArcSignalMarketV2_1.sol";
import {PredictionMarketAMMV2_1} from "../../src/contracts/v2_1/PredictionMarketAMMV2_1.sol";
import {SettlementFixtureV2_1} from "./ArcSignalSettlementOracleV2_1.t.sol";

/// AMM liquidity paths (add, remove, slippage guards, cutoff) for the V2.1 audit coverage.
contract AmmLiquidityV2_1Test is SettlementFixtureV2_1 {
    ArcSignalMarketV2_1 internal market;
    PredictionMarketAMMV2_1 internal amm;

    function setUp() public {
        _deploy();
        market = _create("amm");
        amm = PredictionMarketAMMV2_1(market.amm());
        vm.startPrank(alice);
        usdc.approve(address(market), type(uint256).max);
        market.mintPositions(100e6, alice);
        IERC20(address(market.yesToken())).approve(address(amm), type(uint256).max);
        IERC20(address(market.noToken())).approve(address(amm), type(uint256).max);
        vm.stopPrank();
    }

    function testAddThenRemoveLiquidityReturnsProportionalReserves() public {
        vm.startPrank(alice);
        uint256 shares = amm.addLiquidity(10e6, 10e6, 1, alice);
        assertGt(shares, 0);
        (uint256 yesOut, uint256 noOut) = amm.removeLiquidity(shares, 1, 1, alice);
        vm.stopPrank();
        assertApproxEqAbs(yesOut, 10e6, 2);
        assertApproxEqAbs(noOut, 10e6, 2);
    }

    function testLiquiditySlippageGuardsRevert() public {
        vm.startPrank(alice);
        vm.expectRevert(PredictionMarketAMMV2_1.SlippageExceeded.selector);
        amm.addLiquidity(10e6, 10e6, type(uint256).max, alice);
        uint256 shares = amm.addLiquidity(10e6, 10e6, 1, alice);
        vm.expectRevert(PredictionMarketAMMV2_1.SlippageExceeded.selector);
        amm.removeLiquidity(shares, type(uint256).max, 0, alice);
        vm.expectRevert(PredictionMarketAMMV2_1.InvalidAmount.selector);
        amm.addLiquidity(0, 10e6, 0, alice);
        vm.stopPrank();
    }

    function testAddLiquidityStopsAtTheCutoffButRemovalStillWorks() public {
        vm.prank(alice);
        uint256 shares = amm.addLiquidity(10e6, 10e6, 1, alice);
        vm.warp(market.closeTime() - market.tradingCutoff());
        vm.startPrank(alice);
        vm.expectRevert(PredictionMarketAMMV2_1.MarketUnavailable.selector);
        amm.addLiquidity(1e6, 1e6, 0, alice);
        amm.removeLiquidity(shares, 0, 0, alice);
        vm.stopPrank();
    }

    function testSwapGuardsAndQuote() public {
        uint256 quote = amm.quoteExactInput(true, 5e6);
        vm.startPrank(alice);
        vm.expectRevert(PredictionMarketAMMV2_1.SlippageExceeded.selector);
        amm.swapExactYesForNo(5e6, quote + 1, alice);
        assertEq(amm.swapExactYesForNo(5e6, quote, alice), quote);
        vm.expectRevert(PredictionMarketAMMV2_1.InvalidAmount.selector);
        amm.swapExactNoForYes(0, 0, alice);
        vm.stopPrank();
        amm.collectProtocolFees(); // V2.1: nothing accrues in tokens; a no-op
        assertEq(amm.protocolFeesYes() + amm.protocolFeesNo(), 0);
    }
}
