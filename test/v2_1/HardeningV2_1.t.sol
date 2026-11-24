// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MarketCreationParams, MarketState, BinaryOutcome} from "../../src/contracts/v2_1/ArcSignalTypesV2_1.sol";
import {ArcSignalFactoryV2_1} from "../../src/contracts/v2_1/ArcSignalFactoryV2_1.sol";
import {ArcSignalMarketV2_1} from "../../src/contracts/v2_1/ArcSignalMarketV2_1.sol";
import {PredictionMarketAMMV2_1} from "../../src/contracts/v2_1/PredictionMarketAMMV2_1.sol";
import {SettlementFixtureV2_1} from "./ArcSignalSettlementOracleV2_1.t.sol";

/// V2.1 hardening (rebuild plan Phase 4): trading cutoff, early close, arbitration window before void.
contract HardeningV2_1Test is SettlementFixtureV2_1 {
    function setUp() public {
        _deploy();
    }

    function _one(address market) private pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = market;
    }

    // ---- 1. Trading cutoff -------------------------------------------------------------------------

    function testTradingStopsAtCutoffButPairsCanStillMerge() public {
        ArcSignalMarketV2_1 market = _create("cutoff");
        PredictionMarketAMMV2_1 amm = PredictionMarketAMMV2_1(market.amm());
        vm.startPrank(alice);
        usdc.approve(address(market), type(uint256).max);
        market.mintPositions(20e6, alice);
        IERC20(address(market.noToken())).approve(address(amm), type(uint256).max);
        vm.stopPrank();
        assertTrue(market.tradingOpen());

        vm.warp(market.closeTime() - market.tradingCutoff());
        assertFalse(market.tradingOpen(), "trading stops at the cutoff");
        assertEq(uint256(market.marketState()), uint256(MarketState.OPEN), "the market itself is open until close");

        vm.startPrank(alice);
        vm.expectRevert(ArcSignalMarketV2_1.TradingClosed.selector);
        market.mintPositions(1e6, alice);
        vm.expectRevert(PredictionMarketAMMV2_1.MarketUnavailable.selector);
        amm.swapExactNoForYes(1e6, 0, alice);
        market.redeemPairs(5e6, alice);
        vm.stopPrank();
    }

    function testFactoryRejectsCutoffOutOfBounds() public {
        MarketCreationParams memory p = _params("bounds");
        p.tradingCutoff = 4 minutes;
        vm.expectRevert(ArcSignalFactoryV2_1.InvalidConfiguration.selector);
        factory.createMarket(p);

        p.tradingCutoff = 25 hours;
        vm.expectRevert(ArcSignalFactoryV2_1.InvalidConfiguration.selector);
        factory.createMarket(p);

        p = _params("too-soon");
        p.closeTime = uint64(block.timestamp + 10 minutes);
        p.voidAfter = p.closeTime + p.liveness + 48 hours;
        p.tradingCutoff = 15 minutes;
        vm.expectRevert(ArcSignalFactoryV2_1.InvalidConfiguration.selector);
        factory.createMarket(p);
    }

    // ---- 3. Arbitration window before void --------------------------------------------------------

    function testFactoryRequiresArbitrationWindowBeforeVoid() public {
        MarketCreationParams memory p = _params("window");
        p.voidAfter = p.closeTime + p.liveness + 48 hours - 1;
        vm.expectRevert(ArcSignalFactoryV2_1.InvalidConfiguration.selector);
        factory.createMarket(p);

        p.voidAfter = p.closeTime + p.liveness + 48 hours;
        (address m,) = factory.createMarket(p);
        assertEq(ArcSignalMarketV2_1(m).voidAfter(), p.voidAfter);
    }

    // ---- 2. Early close ---------------------------------------------------------------------------

    function testOperatorClosesEarlyThenMarketSettlesBeforeCloseTime() public {
        ArcSignalMarketV2_1 market = _create("early");
        vm.startPrank(alice);
        usdc.approve(address(market), type(uint256).max);
        market.mintPositions(50e6, alice);
        vm.stopPrank();

        vm.warp(block.timestamp + 1 hours);
        factory.batchCloseEarly(_one(address(market)));
        assertEq(uint256(market.marketState()), uint256(MarketState.CLOSED));
        assertEq(market.closedEarlyAt(), block.timestamp);
        assertLt(block.timestamp, market.closeTime(), "closed before the scheduled close");
        assertFalse(market.tradingOpen());

        bytes32 key = market.requestResolution();
        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
        vm.warp(block.timestamp + LIVENESS);
        market.settleResolution();
        assertEq(uint256(market.outcome()), uint256(BinaryOutcome.YES));

        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        market.redeemWinning(50e6, alice);
        assertEq(usdc.balanceOf(alice) - before, 50e6);
    }

    function testCloseEarlyIsOperatorOnly() public {
        ArcSignalMarketV2_1 market = _create("auth");
        address[] memory list = _one(address(market));
        vm.prank(alice);
        vm.expectRevert();
        factory.batchCloseEarly(list);
        vm.prank(alice);
        vm.expectRevert(ArcSignalMarketV2_1.Unauthorized.selector);
        market.closeEarly();
        assertEq(market.closedEarlyAt(), 0);
    }

    function testCloseEarlyOnlyWhileOpen() public {
        ArcSignalMarketV2_1 market = _create("late");
        vm.warp(market.closeTime());
        factory.batchCloseEarly(_one(address(market)));
        assertEq(market.closedEarlyAt(), 0, "an already-closed market is not closed early");
    }
}
