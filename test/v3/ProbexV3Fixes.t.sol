// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {MarketState} from "../../src/contracts/v3/ProbexTypesV3.sol";
import {ProbexFactoryV3} from "../../src/contracts/v3/ProbexFactoryV3.sol";
import {ProbexMarketV3} from "../../src/contracts/v3/ProbexMarketV3.sol";
import {ProbexSettlementOracleV3} from "../../src/contracts/v3/ProbexSettlementOracleV3.sol";
import {SettlementFixtureV3} from "./ProbexSettlementOracleV3.t.sol";

/// The V3 fixes on top of V2.1 (mainnet plan 6.5). One section per fix.
contract ProbexV3FixesTest is SettlementFixtureV3 {
    bytes32 constant REASON = keccak256("venue settled early: https://example.test/market/1");

    function setUp() public {
        _deploy();
    }

    function _one(address market) private pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = market;
    }

    function _reason(bytes32 reason) private pure returns (bytes32[] memory list) {
        list = new bytes32[](1);
        list[0] = reason;
    }

    // ---- C3. Early close only for markets created with allowsEarlyClose, with a reason ---------------

    function testEarlyCloseFlagIsFixedAtCreation() public {
        assertFalse(_create("plain").allowsEarlyClose());
        assertTrue(_createEarlyClose("early").allowsEarlyClose());
    }

    function testMarketCreatedWithoutTheFlagCannotCloseEarly() public {
        ProbexMarketV3 market = _create("plain");
        factory.batchCloseEarly(_one(address(market)), _reason(REASON));
        assertEq(uint256(market.marketState()), uint256(MarketState.OPEN), "still open");
        assertEq(market.closedEarlyAt(), 0);

        vm.prank(address(factory));
        vm.expectRevert(ProbexMarketV3.EarlyCloseNotAllowed.selector);
        market.closeEarly(REASON);
    }

    function testEarlyCloseRecordsTheReason() public {
        ProbexMarketV3 market = _createEarlyClose("early");
        vm.expectEmit(address(market));
        emit ProbexMarketV3.MarketClosedEarly(market.marketId(), uint64(block.timestamp), market.closeTime(), REASON);
        factory.batchCloseEarly(_one(address(market)), _reason(REASON));
        assertEq(market.closeReasonHash(), REASON);
        assertEq(uint256(market.marketState()), uint256(MarketState.CLOSED));
    }

    function testEarlyCloseNeedsAReason() public {
        ProbexMarketV3 market = _createEarlyClose("early");
        vm.prank(address(factory));
        vm.expectRevert(ProbexMarketV3.InvalidConfiguration.selector);
        market.closeEarly(bytes32(0));
    }

    function testBatchCloseEarlyNeedsOneReasonPerMarket() public {
        ProbexMarketV3 market = _createEarlyClose("early");
        vm.expectRevert(ProbexFactoryV3.InvalidBatch.selector);
        factory.batchCloseEarly(_one(address(market)), new bytes32[](0));
    }

    // ---- C4. Caps: the pauser lowers them at once; raising waits 2 days and never passes the hard limits ----

    function _pauser() private returns (address pauser) {
        pauser = makeAddr("pauser");
        factory.grantRole(factory.PAUSER_ROLE(), pauser);
    }

    function testCapsStartAtTheHardLimits() public view {
        assertEq(factory.maxMarketCollateral(), 100_000e6);
        assertEq(factory.maxProtocolCollateral(), 150_000e6);
        assertEq(factory.maxInitialLiquidity(), 10_000e6);
        assertEq(factory.hardMaxMarketCollateral(), 100_000e6);
        assertEq(factory.hardMaxProtocolCollateral(), 150_000e6);
        assertEq(factory.hardMaxInitialLiquidity(), 10_000e6);
    }

    function testPauserLowersCapsAtOnceAndNewMarketsFollowThem() public {
        address pauser = _pauser();
        vm.prank(pauser);
        factory.lowerCaps(1_000e6, 2_000e6, 50e6);
        assertEq(factory.maxMarketCollateral(), 1_000e6);
        assertEq(factory.maxProtocolCollateral(), 2_000e6);
        assertEq(factory.maxInitialLiquidity(), 50e6);
        vm.expectRevert(ProbexFactoryV3.ExposureLimitExceeded.selector);
        _create("seeded with 100 USDC");
    }

    function testLowerCapsRefusesAnIncreaseAndOutsiders() public {
        address pauser = _pauser();
        vm.prank(pauser);
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        factory.lowerCaps(100_000e6 + 1, 150_000e6, 10_000e6);
        vm.prank(alice);
        vm.expectRevert();
        factory.lowerCaps(1_000e6, 2_000e6, 50e6);
    }

    function testCapsMustStayConsistent() public {
        address pauser = _pauser();
        vm.startPrank(pauser);
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        factory.lowerCaps(1_000e6, 999e6, 50e6); // protocol below one market
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        factory.lowerCaps(1_000e6, 2_000e6, 1_001e6); // seed above the market cap
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        factory.lowerCaps(0, 0, 0);
        vm.stopPrank();
    }

    function testRaisingCapsWaitsTwoDays() public {
        factory.lowerCaps(1_000e6, 2_000e6, 50e6);
        factory.scheduleCapRaise(5_000e6, 8_000e6, 500e6);
        assertEq(factory.maxMarketCollateral(), 1_000e6, "nothing changes yet");

        vm.warp(block.timestamp + 2 days - 1);
        vm.expectRevert(ProbexFactoryV3.CapRaiseNotReady.selector);
        factory.applyCapRaise();

        vm.warp(block.timestamp + 1);
        factory.applyCapRaise();
        assertEq(factory.maxMarketCollateral(), 5_000e6);
        assertEq(factory.maxProtocolCollateral(), 8_000e6);
        assertEq(factory.maxInitialLiquidity(), 500e6);

        vm.expectRevert(ProbexFactoryV3.CapRaiseNotReady.selector);
        factory.applyCapRaise(); // used up
    }

    function testRaiseCannotPassTheHardLimits() public {
        factory.lowerCaps(1_000e6, 2_000e6, 50e6);
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        factory.scheduleCapRaise(100_000e6 + 1, 150_000e6, 10_000e6);
    }

    function testOnlyTheAdminRaisesCaps() public {
        address pauser = _pauser();
        vm.prank(pauser);
        vm.expectRevert();
        factory.scheduleCapRaise(5_000e6, 8_000e6, 500e6);
    }

    function testLoweringCancelsAPendingRaise() public {
        address pauser = _pauser();
        factory.lowerCaps(1_000e6, 2_000e6, 50e6);
        factory.scheduleCapRaise(5_000e6, 8_000e6, 500e6);
        vm.prank(pauser);
        factory.lowerCaps(500e6, 1_000e6, 20e6);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(ProbexFactoryV3.CapRaiseNotReady.selector);
        factory.applyCapRaise();
        assertEq(factory.maxMarketCollateral(), 500e6);
    }

    function testHoldersCanStillExitAfterCapsDropBelowWhatTheyHold() public {
        ProbexMarketV3 market = _create("exit");
        vm.startPrank(alice);
        usdc.approve(address(market), type(uint256).max);
        market.mintPositions(50e6, alice);
        vm.stopPrank();
        factory.lowerCaps(1e6, 1e6, 0);
        assertGt(factory.marketOutstandingCollateral(address(market)), factory.maxMarketCollateral());

        vm.prank(alice);
        vm.expectRevert(ProbexFactoryV3.ExposureLimitExceeded.selector);
        market.mintPositions(1e6, alice);

        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        market.redeemPairs(50e6, alice);
        assertEq(usdc.balanceOf(alice) - before, 50e6, "pairs still redeem in full");
    }

    function testPauserCancelsARaiseByKeepingTheCurrentCaps() public {
        address pauser = _pauser();
        factory.lowerCaps(1_000e6, 2_000e6, 50e6);
        factory.scheduleCapRaise(5_000e6, 8_000e6, 500e6);
        vm.prank(pauser);
        factory.lowerCaps(1_000e6, 2_000e6, 50e6);
        (,,, uint64 readyAt) = factory.pendingCaps();
        assertEq(readyAt, 0, "raise cancelled");
        assertEq(factory.maxMarketCollateral(), 1_000e6, "caps unchanged");
    }

    function testAdminCancelsAScheduledRaise() public {
        factory.lowerCaps(1_000e6, 2_000e6, 50e6);
        vm.expectRevert(ProbexFactoryV3.CapRaiseNotReady.selector);
        factory.cancelCapRaise(); // nothing scheduled
        factory.scheduleCapRaise(5_000e6, 8_000e6, 500e6);
        vm.prank(alice);
        vm.expectRevert();
        factory.cancelCapRaise();
        factory.cancelCapRaise();
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(ProbexFactoryV3.CapRaiseNotReady.selector);
        factory.applyCapRaise();
        assertEq(factory.maxMarketCollateral(), 1_000e6);
    }

    // ---- C5. A held dispute bond goes back to the disputer if the arbiter has not ruled in 30 days -------

    function _heldBond(string memory name) private returns (bytes32 key) {
        ProbexMarketV3 market;
        (market, key) = _closedAndRequested(name);
        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
        vm.prank(disputer);
        oracle.disputeOutcome(key);
        vm.warp(market.voidAfter());
        market.voidExpiredMarket();
        oracle.closeVoided(key);
    }

    function testHeldBondReturnsToTheDisputerAfterThirtyDays() public {
        uint256 before = usdc.balanceOf(disputer);
        bytes32 key = _heldBond("timeout");
        assertEq(oracle.heldBondSince(key), block.timestamp);

        vm.warp(block.timestamp + 30 days - 1);
        vm.expectRevert(ProbexSettlementOracleV3.HeldBondNotExpired.selector);
        oracle.reclaimHeldBond(key);

        vm.warp(block.timestamp + 1);
        vm.prank(alice); // anyone may trigger it; the bond only ever goes to the disputer
        oracle.reclaimHeldBond(key);
        assertEq(usdc.balanceOf(disputer), before, "disputer got the bond back");
        assertEq(oracle.heldBond(key), 0);

        vm.expectRevert(ProbexSettlementOracleV3.InvalidState.selector);
        oracle.reclaimHeldBond(key);
    }

    function testArbiterRulingBeforeTheTimeoutStillWins() public {
        bytes32 key = _heldBond("ruled");
        uint256 before = usdc.balanceOf(treasury);
        vm.prank(arbiter);
        oracle.releaseHeldBond(key, false);
        assertEq(usdc.balanceOf(treasury) - before, BOND);
        vm.warp(block.timestamp + 30 days);
        vm.expectRevert(ProbexSettlementOracleV3.InvalidState.selector);
        oracle.reclaimHeldBond(key);
    }

    function testNothingToReclaimWithoutAHeldBond() public {
        (, bytes32 key) = _closedAndRequested("none");
        vm.warp(block.timestamp + 60 days);
        vm.expectRevert(ProbexSettlementOracleV3.InvalidState.selector);
        oracle.reclaimHeldBond(key);
    }
}
