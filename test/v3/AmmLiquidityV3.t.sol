// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ProbexMarketV3} from "../../src/contracts/v3/ProbexMarketV3.sol";
import {ProbexPredictionMarketAMMV3} from "../../src/contracts/v3/ProbexPredictionMarketAMMV3.sol";
import {SettlementFixtureV3} from "./ProbexSettlementOracleV3.t.sol";

/// AMM liquidity paths (add, remove, slippage guards, cutoff) for the V2.1 audit coverage.
contract AmmLiquidityV3Test is SettlementFixtureV3 {
    ProbexMarketV3 internal market;
    ProbexPredictionMarketAMMV3 internal amm;

    function setUp() public {
        _deploy();
        market = _create("amm");
        amm = ProbexPredictionMarketAMMV3(market.amm());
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
        vm.expectRevert(ProbexPredictionMarketAMMV3.SlippageExceeded.selector);
        amm.addLiquidity(10e6, 10e6, type(uint256).max, alice);
        uint256 shares = amm.addLiquidity(10e6, 10e6, 1, alice);
        vm.expectRevert(ProbexPredictionMarketAMMV3.SlippageExceeded.selector);
        amm.removeLiquidity(shares, type(uint256).max, 0, alice);
        vm.expectRevert(ProbexPredictionMarketAMMV3.InvalidAmount.selector);
        amm.addLiquidity(0, 10e6, 0, alice);
        vm.stopPrank();
    }

    function testAddLiquidityStopsAtTheCutoffButRemovalStillWorks() public {
        vm.prank(alice);
        uint256 shares = amm.addLiquidity(10e6, 10e6, 1, alice);
        vm.warp(market.closeTime() - market.tradingCutoff());
        vm.startPrank(alice);
        vm.expectRevert(ProbexPredictionMarketAMMV3.MarketUnavailable.selector);
        amm.addLiquidity(1e6, 1e6, 0, alice);
        amm.removeLiquidity(shares, 0, 0, alice);
        vm.stopPrank();
    }

    function testSwapGuardsAndQuote() public {
        uint256 quote = amm.quoteExactInput(true, 5e6);
        vm.startPrank(alice);
        vm.expectRevert(ProbexPredictionMarketAMMV3.SlippageExceeded.selector);
        amm.swapExactYesForNo(5e6, quote + 1, alice);
        assertEq(amm.swapExactYesForNo(5e6, quote, alice), quote);
        vm.expectRevert(ProbexPredictionMarketAMMV3.InvalidAmount.selector);
        amm.swapExactNoForYes(0, 0, alice);
        vm.stopPrank();
        amm.collectProtocolFees(); // V2.1: nothing accrues in tokens; a no-op
        assertEq(amm.protocolFeesYes() + amm.protocolFeesNo(), 0);
    }
}
