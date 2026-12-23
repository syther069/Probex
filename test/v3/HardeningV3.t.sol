// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MarketCreationParams, MarketState, BinaryOutcome} from "../../src/contracts/v3/ProbexTypesV3.sol";
import {ProbexFactoryV3} from "../../src/contracts/v3/ProbexFactoryV3.sol";
import {ProbexMarketV3} from "../../src/contracts/v3/ProbexMarketV3.sol";
import {ProbexPredictionMarketAMMV3} from "../../src/contracts/v3/ProbexPredictionMarketAMMV3.sol";
import {ProbexSettlementOracleV3} from "../../src/contracts/v3/ProbexSettlementOracleV3.sol";
import {SettlementFixtureV3} from "./ProbexSettlementOracleV3.t.sol";

/// V2.1 hardening (rebuild plan Phase 4): trading cutoff, early close, arbitration window before void.
contract HardeningV3Test is SettlementFixtureV3 {
    function setUp() public {
        _deploy();
    }

    function _one(address market) private pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = market;
    }

    function _reasons(uint256 n) private pure returns (bytes32[] memory list) {
        list = new bytes32[](n);
        for (uint256 i; i < n; ++i) list[i] = keccak256("closed early");
    }

    // ---- 1. Trading cutoff -------------------------------------------------------------------------

    function testTradingStopsAtCutoffButPairsCanStillMerge() public {
        ProbexMarketV3 market = _create("cutoff");
        ProbexPredictionMarketAMMV3 amm = ProbexPredictionMarketAMMV3(market.amm());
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
        vm.expectRevert(ProbexMarketV3.TradingClosed.selector);
        market.mintPositions(1e6, alice);
        vm.expectRevert(ProbexPredictionMarketAMMV3.MarketUnavailable.selector);
        amm.swapExactNoForYes(1e6, 0, alice);
        market.redeemPairs(5e6, alice);
        vm.stopPrank();
    }

    function testFactoryRejectsCutoffOutOfBounds() public {
        MarketCreationParams memory p = _params("bounds");
        p.tradingCutoff = 4 minutes;
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        factory.createMarket(p);

        p.tradingCutoff = 25 hours;
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        factory.createMarket(p);

        p = _params("too-soon");
        p.closeTime = uint64(block.timestamp + 10 minutes);
        p.voidAfter = p.closeTime + p.liveness + 48 hours;
        p.tradingCutoff = 15 minutes;
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        factory.createMarket(p);
    }

    // ---- 3. Arbitration window before void --------------------------------------------------------

    function testFactoryRequiresArbitrationWindowBeforeVoid() public {
        MarketCreationParams memory p = _params("window");
        p.voidAfter = p.closeTime + p.liveness + 48 hours - 1;
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        factory.createMarket(p);

        p.voidAfter = p.closeTime + p.liveness + 48 hours;
        (address m,) = factory.createMarket(p);
        assertEq(ProbexMarketV3(m).voidAfter(), p.voidAfter);
    }

    // ---- 2. Early close ---------------------------------------------------------------------------

    function testOperatorClosesEarlyThenMarketSettlesBeforeCloseTime() public {
        ProbexMarketV3 market = _createEarlyClose("early");
        vm.startPrank(alice);
        usdc.approve(address(market), type(uint256).max);
        market.mintPositions(50e6, alice);
        vm.stopPrank();

        vm.warp(block.timestamp + 1 hours);
        factory.batchCloseEarly(_one(address(market)), _reasons(1));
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
        ProbexMarketV3 market = _createEarlyClose("auth");
        address[] memory list = _one(address(market));
        vm.prank(alice);
        vm.expectRevert();
        factory.batchCloseEarly(list, _reasons(1));
        vm.prank(alice);
        vm.expectRevert(ProbexMarketV3.Unauthorized.selector);
        market.closeEarly(keccak256("closed early"));
        assertEq(market.closedEarlyAt(), 0);
    }

    function testCloseEarlyOnlyWhileOpen() public {
        ProbexMarketV3 market = _createEarlyClose("late");
        vm.warp(market.closeTime());
        factory.batchCloseEarly(_one(address(market)), _reasons(1));
        assertEq(market.closedEarlyAt(), 0, "an already-closed market is not closed early");
    }

    // ---- 3b. Dispute bond held on void; no late proposals ------------------------------------------

    function _disputedThenVoided(string memory name) private returns (ProbexMarketV3 market, bytes32 key) {
        (market, key) = _closedAndRequested(name);
        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
        vm.prank(disputer);
        oracle.disputeOutcome(key);
        vm.warp(market.voidAfter());
        market.voidExpiredMarket();
    }

    function testVoidHoldsTheDisputeBondForTheArbiter() public {
        uint256 before = usdc.balanceOf(disputer);
        (, bytes32 key) = _disputedThenVoided("held");
        oracle.closeVoided(key);
        assertEq(usdc.balanceOf(disputer), before - BOND, "no automatic refund on void");
        assertEq(oracle.heldBond(key), BOND);

        vm.prank(alice);
        vm.expectRevert(ProbexSettlementOracleV3.Unauthorized.selector);
        oracle.releaseHeldBond(key, true);

        vm.prank(arbiter);
        oracle.releaseHeldBond(key, true);
        assertEq(usdc.balanceOf(disputer), before, "arbiter refunded the disputer");
        assertEq(oracle.heldBond(key), 0);
        vm.prank(arbiter);
        vm.expectRevert(ProbexSettlementOracleV3.InvalidState.selector);
        oracle.releaseHeldBond(key, true);
    }

    function testArbiterCanForfeitAHeldBondToTreasury() public {
        (, bytes32 key) = _disputedThenVoided("forfeit");
        oracle.closeVoided(key);
        uint256 before = usdc.balanceOf(treasury);
        vm.prank(arbiter);
        oracle.releaseHeldBond(key, false);
        assertEq(usdc.balanceOf(treasury) - before, BOND);
    }

    function testProposalMustLeaveTheDisputeWindowBeforeVoid() public {
        (ProbexMarketV3 market, bytes32 key) = _closedAndRequested("late-propose");
        vm.warp(market.voidAfter() - market.liveness() + 1);
        vm.prank(proposer);
        vm.expectRevert(ProbexSettlementOracleV3.TooLateToPropose.selector);
        oracle.proposeOutcome(key, YES);
    }

    // Review I2: a proposal must leave its liveness AND the arbitration window before voidAfter.
    function testProposalMustLeaveTheArbitrationWindowBeforeVoid() public {
        (ProbexMarketV3 market, bytes32 key) = _closedAndRequested("late-arbitration");
        uint256 lastOk = market.voidAfter() - market.liveness() - market.ARBITRATION_WINDOW();
        vm.warp(lastOk + 1);
        vm.prank(proposer);
        vm.expectRevert(ProbexSettlementOracleV3.TooLateToPropose.selector);
        oracle.proposeOutcome(key, YES);
        vm.warp(lastOk);
        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
    }

    // Review I1: the losing side must not void a proposed result that can still settle.
    function testVoidCannotPreemptAProposedResult() public {
        (ProbexMarketV3 market, bytes32 key) = _closedAndRequested("no-preempt");
        vm.warp(market.voidAfter() - market.liveness() - market.ARBITRATION_WINDOW());
        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
        vm.warp(market.voidAfter());
        vm.expectRevert(ProbexMarketV3.ResolutionNotReady.selector);
        market.voidExpiredMarket();
        oracle.settle(key);
        assertEq(uint8(market.marketState()), uint8(MarketState.RESOLVED));
    }

    // ---- 4. Two-step ownership, delayed treasury ----------------------------------------------------

    function testOwnershipTransferNeedsAcceptance() public {
        vm.prank(owner);
        oracle.transferOwnership(alice);
        assertEq(oracle.owner(), owner, "nothing changes until accepted");
        assertEq(oracle.pendingOwner(), alice);

        vm.prank(disputer);
        vm.expectRevert(ProbexSettlementOracleV3.Unauthorized.selector);
        oracle.acceptOwnership();

        vm.prank(alice);
        oracle.acceptOwnership();
        assertEq(oracle.owner(), alice);
        assertEq(oracle.pendingOwner(), address(0));
    }

    function testOwnerCanCancelAPendingTransfer() public {
        vm.startPrank(owner);
        oracle.transferOwnership(alice);
        oracle.transferOwnership(address(0));
        vm.stopPrank();
        vm.prank(alice);
        vm.expectRevert(ProbexSettlementOracleV3.Unauthorized.selector);
        oracle.acceptOwnership();
    }

    function testTreasuryChangeWaitsTwoDays() public {
        address newTreasury = makeAddr("newTreasury");
        vm.prank(owner);
        oracle.proposeTreasury(newTreasury);
        vm.prank(newTreasury);
        vm.expectRevert(ProbexSettlementOracleV3.InvalidState.selector);
        oracle.acceptTreasury();
        vm.warp(block.timestamp + 2 days);
        vm.prank(newTreasury);
        oracle.acceptTreasury();
        assertEq(oracle.treasury(), newTreasury);
    }

    // ---- 5. Only registered markets can request resolution -----------------------------------------

    function testUnregisteredCallerCannotRequestResolution() public {
        vm.prank(alice);
        vm.expectRevert(ProbexSettlementOracleV3.UnregisteredMarket.selector);
        oracle.requestResolution(bytes32("fake"), bytes32("id"), address(usdc), 0, BOND, 2 hours, "x");
    }

    function testFactoryCanOnlyBeSetOnce() public {
        vm.prank(owner);
        vm.expectRevert(ProbexSettlementOracleV3.InvalidState.selector);
        oracle.setFactory(alice);
    }

    // ---- 4b. Two-step admin with a delay on the factory, registries and fee controller ---------------

    function testAdminRoleMovesOnlyInTwoStepsAfterTwoDays() public {
        bytes32 adminRole = factory.DEFAULT_ADMIN_ROLE();
        vm.expectRevert();
        factory.grantRole(adminRole, alice);

        factory.beginDefaultAdminTransfer(alice);
        vm.prank(alice);
        vm.expectRevert();
        factory.acceptDefaultAdminTransfer();

        vm.warp(block.timestamp + 2 days + 1);
        vm.prank(alice);
        factory.acceptDefaultAdminTransfer();
        assertTrue(factory.hasRole(adminRole, alice));
        assertFalse(factory.hasRole(adminRole, address(this)));
    }

    function testEveryAdminContractUsesTheTwoDayDelay() public view {
        assertEq(uint256(factory.defaultAdminDelay()), 2 days);
        assertEq(uint256(factory.categoryRegistry().defaultAdminDelay()), 2 days);
        assertEq(uint256(factory.oraclePolicyRegistry().defaultAdminDelay()), 2 days);
        assertEq(uint256(factory.feeController().defaultAdminDelay()), 2 days);
    }

    // ---- 6. Protocol fee in USDC, on mint ------------------------------------------------------------

    function testProtocolFeeIsTakenInUsdcOnMintNotInOutcomeTokens() public {
        ProbexMarketV3 market = _create("fee");
        ProbexPredictionMarketAMMV3 amm = ProbexPredictionMarketAMMV3(market.amm());
        address feeController = address(factory.feeController());
        assertEq(IERC20(address(usdc)).balanceOf(feeController), 0, "seeding liquidity pays no protocol fee");
        assertEq(amm.protocolFeeBps(), 0, "swaps carry the LP fee only");

        uint256 fee = market.protocolFeeFor(100e6);
        assertEq(fee, 100e6 * 50 / 10_000);
        uint256 before = usdc.balanceOf(alice);
        vm.startPrank(alice);
        usdc.approve(address(market), type(uint256).max);
        market.mintPositions(100e6, alice);
        IERC20(address(market.noToken())).approve(address(amm), type(uint256).max);
        amm.swapExactNoForYes(10e6, 0, alice);
        vm.stopPrank();

        assertEq(before - usdc.balanceOf(alice), 100e6 + fee, "N pairs cost N plus the fee");
        assertEq(IERC20(address(market.yesToken())).balanceOf(alice) >= 100e6, true);
        assertEq(usdc.balanceOf(feeController), fee, "fee lands in the fee controller as USDC");
        assertEq(amm.protocolFeesYes() + amm.protocolFeesNo(), 0, "no fee in YES/NO tokens");
        assertEq(market.collateralLiability(), 100e6 + 100e6, "liability counts pairs only (seed + mint)");
    }

    // Review M4: the fee rounds up, so splitting a mint into dust pays at least the same fee.
    function testProtocolFeeRoundsUp() public {
        ProbexMarketV3 market = _create("fee-ceil");
        assertEq(market.protocolFeeFor(0), 0);
        assertEq(market.protocolFeeFor(1), 1, "dust pays one unit");
        assertEq(market.protocolFeeFor(199), 1);
        assertEq(market.protocolFeeFor(201), 2);
        assertEq(market.protocolFeeFor(200), 1, "exact multiples are unchanged");
    }
}
