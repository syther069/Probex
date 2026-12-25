// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {MarketCreationParams, MarketState, OracleState, BinaryOutcome} from "../../src/contracts/v3/ProbexTypesV3.sol";
import {ProbexFactoryV3} from "../../src/contracts/v3/ProbexFactoryV3.sol";
import {ProbexMarketV3} from "../../src/contracts/v3/ProbexMarketV3.sol";
import {ProbexPredictionMarketAMMV3} from "../../src/contracts/v3/ProbexPredictionMarketAMMV3.sol";
import {ProbexSettlementOracleV3} from "../../src/contracts/v3/ProbexSettlementOracleV3.sol";
import {SettlementFixtureV3, SettleMockUSDCV3} from "./ProbexSettlementOracleV3.t.sol";

/// USDC that refuses transfers to and from chosen addresses, as Circle's does.
contract BlocklistUSDCV3 is SettleMockUSDCV3 {
    mapping(address account => bool) public blocked;

    function setBlocked(address account, bool value) external {
        blocked[account] = value;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!blocked[from] && !blocked[to], "Blocked address");
        super._update(from, to, value);
    }
}

/// Batches must either do the work or revert, so a gas estimate can never be mined with no effect.
contract BatchGasV3Test is SettlementFixtureV3 {
    function setUp() public {
        _deploy();
    }

    function _one(ProbexMarketV3 market) private pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = address(market);
    }

    /// Runs the call with rising gas limits. Every limit must either revert or do the work.
    function _sweep(bytes memory data, function() external view returns (bool) done) private {
        bool worked;
        for (uint256 gasLimit = 30_000; gasLimit < 900_000; gasLimit += 1_500) {
            uint256 snapshot = vm.snapshotState();
            (bool ok,) = address(factory).call{gas: gasLimit}(data);
            if (ok) {
                assertTrue(done(), string.concat("succeeded with no effect at ", vm.toString(gasLimit)));
                worked = true;
            }
            vm.revertToStateAndDelete(snapshot);
        }
        assertTrue(worked, "never worked");
    }

    ProbexMarketV3 private swept;

    function requested() external view returns (bool) {
        return swept.oracleState() == OracleState.REQUESTED;
    }

    function resolved() external view returns (bool) {
        return swept.marketState() == MarketState.RESOLVED;
    }

    function voided() external view returns (bool) {
        return swept.marketState() == MarketState.VOIDED;
    }

    function closedEarly() external view returns (bool) {
        return swept.closedEarlyAt() != 0;
    }

    function testBatchRequestNeverSucceedsWithoutEffect() public {
        swept = _create("gas-request");
        vm.warp(swept.closeTime());
        _sweep(abi.encodeCall(factory.batchRequestResolution, (_one(swept))), this.requested);
    }

    function testBatchRequestWithTheLongestTextNeverSucceedsWithoutEffect() public {
        MarketCreationParams memory p = _params("gas-long");
        p.ancillaryData = new bytes(4_096);
        for (uint256 i; i < p.ancillaryData.length; ++i) {
            p.ancillaryData[i] = "a";
        }
        (address market,) = factory.createMarket(p);
        swept = ProbexMarketV3(market);
        vm.warp(swept.closeTime());
        _sweep(abi.encodeCall(factory.batchRequestResolution, (_one(swept))), this.requested);
    }

    function testBatchSettleNeverSucceedsWithoutEffect() public {
        bytes32 key;
        (swept, key) = _closedAndRequested("gas-settle");
        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
        vm.warp(block.timestamp + LIVENESS);
        _sweep(abi.encodeCall(factory.batchSettleResolution, (_one(swept))), this.resolved);
    }

    function testBatchVoidNeverSucceedsWithoutEffect() public {
        swept = _create("gas-void");
        vm.warp(swept.voidAfter());
        _sweep(abi.encodeCall(factory.batchVoidExpired, (_one(swept))), this.voided);
    }

    function testBatchCloseEarlyNeverSucceedsWithoutEffect() public {
        swept = _createEarlyClose("gas-close");
        bytes32[] memory reasons = new bytes32[](1);
        reasons[0] = keccak256("reason");
        _sweep(abi.encodeCall(factory.batchCloseEarly, (_one(swept), reasons)), this.closedEarly);
    }

    /// With several markets, no gas limit may leave out one that could have been requested.
    function testBatchOfThreeIsAllOrNothingOnGas() public {
        address[] memory list = new address[](3);
        for (uint256 i; i < 3; ++i) {
            list[i] = address(_create(string.concat("gas-three-", vm.toString(i))));
        }
        vm.warp(ProbexMarketV3(list[0]).closeTime());
        bytes memory data = abi.encodeCall(factory.batchRequestResolution, (list));
        bool worked;
        for (uint256 gasLimit = 60_000; gasLimit < 1_500_000; gasLimit += 6_000) {
            uint256 snapshot = vm.snapshotState();
            (bool ok,) = address(factory).call{gas: gasLimit}(data);
            if (ok) {
                worked = true;
                for (uint256 i; i < 3; ++i) {
                    assertTrue(ProbexMarketV3(list[i]).oracleState() == OracleState.REQUESTED, "one was left out");
                }
            }
            vm.revertToStateAndDelete(snapshot);
        }
        assertTrue(worked);
    }

    /// A market that really refuses is still only reported; the others go through.
    function testARealRefusalDoesNotStopTheOthers() public {
        ProbexMarketV3 closed = _create("refuse-a");
        MarketCreationParams memory p = _params("refuse-b");
        p.closeTime += 1 days;
        p.voidAfter += 1 days;
        (address open,) = factory.createMarket(p);
        ProbexMarketV3 last = _create("refuse-c");
        address[] memory list = new address[](3);
        (list[0], list[1], list[2]) = (address(closed), open, address(last));
        vm.warp(closed.closeTime());
        factory.batchRequestResolution(list);
        assertTrue(closed.oracleState() == OracleState.REQUESTED);
        assertTrue(ProbexMarketV3(open).oracleState() == OracleState.NONE);
        assertTrue(last.oracleState() == OracleState.REQUESTED);
    }
}

/// A blocked payee must not stop a ruling.
contract BlockedPayeeV3Test is SettlementFixtureV3 {
    BlocklistUSDCV3 private blocklist;

    function setUp() public {
        _deploy();
        // Same storage layout as the fixture's token, plus the blocklist.
        vm.etch(address(usdc), address(new BlocklistUSDCV3()).code);
        blocklist = BlocklistUSDCV3(address(usdc));
    }

    function _disputed(string memory name) private returns (ProbexMarketV3 market, bytes32 key) {
        MarketCreationParams memory p = _params(name);
        p.oracleReward = 0;
        (address m,) = factory.createMarket(p);
        market = ProbexMarketV3(m);
        vm.warp(market.closeTime());
        key = market.requestResolution();
        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
        vm.prank(disputer);
        oracle.disputeOutcome(key);
    }

    function testBlockedDisputerDoesNotStopTheRuling() public {
        (ProbexMarketV3 market, bytes32 key) = _disputed("blocked-disputer");
        blocklist.setBlocked(disputer, true);
        vm.prank(arbiter);
        oracle.arbitrate(key, NO);
        assertTrue(market.outcome() == BinaryOutcome.NO);
        assertEq(oracle.heldBond(key), BOND, "the bond waits for the disputer");

        vm.expectRevert();
        oracle.reclaimHeldBond(key);
        blocklist.setBlocked(disputer, false);
        vm.warp(block.timestamp + 30 days);
        uint256 before = usdc.balanceOf(disputer);
        oracle.reclaimHeldBond(key);
        assertEq(usdc.balanceOf(disputer) - before, BOND);
        assertEq(usdc.balanceOf(address(oracle)), 0);
    }

    function testBlockedTreasuryDoesNotStopTheRulingAndKeepsItsClaim() public {
        (ProbexMarketV3 market, bytes32 key) = _disputed("blocked-treasury");
        blocklist.setBlocked(treasury, true);
        vm.prank(arbiter);
        oracle.arbitrate(key, YES);
        assertTrue(market.outcome() == BinaryOutcome.YES);
        assertEq(oracle.heldBond(key), BOND, "the bond waits for the treasury");

        // The disputer lost, so the timeout must not hand the bond back.
        vm.warp(block.timestamp + 3650 days);
        vm.expectRevert(ProbexSettlementOracleV3.HeldBondNotExpired.selector);
        oracle.reclaimHeldBond(key);

        blocklist.setBlocked(treasury, false);
        vm.prank(arbiter);
        oracle.releaseHeldBond(key, false);
        assertEq(usdc.balanceOf(treasury), BOND);
        assertEq(usdc.balanceOf(address(oracle)), 0);
    }

    /// The fallback must not be reachable by giving the ruling too little gas.
    function testNoGasLimitHoldsABondThatCouldBePaid() public {
        (, bytes32 key) = _disputed("gas-ruling");
        bytes memory data = abi.encodeCall(oracle.arbitrate, (key, NO));
        bool worked;
        for (uint256 gasLimit = 30_000; gasLimit < 6_000_000; gasLimit += gasLimit < 400_000 ? 1_500 : 100_000) {
            uint256 snapshot = vm.snapshotState();
            vm.prank(arbiter);
            (bool ok,) = address(oracle).call{gas: gasLimit}(data);
            if (ok) {
                worked = true;
                assertEq(oracle.heldBond(key), 0, "held a bond that could be paid");
            }
            vm.revertToStateAndDelete(snapshot);
        }
        assertTrue(worked);
    }
}

/// Adding liquidity takes only what the shares are worth.
contract AddLiquidityV3Test is SettlementFixtureV3 {
    ProbexMarketV3 private market;
    ProbexPredictionMarketAMMV3 private pool;

    function setUp() public {
        _deploy();
        market = _create("liquidity");
        pool = ProbexPredictionMarketAMMV3(market.amm());
        usdc.approve(address(market), type(uint256).max);
        market.mintPositions(5_000e6, address(this));
        market.yesToken().approve(address(pool), type(uint256).max);
        market.noToken().approve(address(pool), type(uint256).max);
    }

    /// forge-config: default.fuzz.runs = 512
    /// forge-config: arc.fuzz.runs = 512
    function testFuzzAddLiquidityTakesOnlyTheMatchingPart(uint256 swapIn, uint256 yesIn, uint256 noIn, bool yesForNo)
        public
    {
        swapIn = bound(swapIn, 1e4, 1_000e6);
        yesIn = bound(yesIn, 1e4, 1_000e6);
        noIn = bound(noIn, 1e4, 1_000e6);
        if (yesForNo) pool.swapExactYesForNo(swapIn, 0, address(this));
        else pool.swapExactNoForYes(swapIn, 0, address(this));

        (uint256 yesReserve, uint256 noReserve) = pool.reserves();
        uint256 supply = pool.totalSupply();
        uint256 yesBefore = market.yesToken().balanceOf(address(this));
        uint256 noBefore = market.noToken().balanceOf(address(this));
        uint256 shares = pool.addLiquidity(yesIn, noIn, 0, address(this));
        uint256 yesPaid = yesBefore - market.yesToken().balanceOf(address(this));
        uint256 noPaid = noBefore - market.noToken().balanceOf(address(this));

        assertLe(yesPaid, yesIn);
        assertLe(noPaid, noIn);
        // Never less than the share of the pool that was issued, and at most one unit more.
        assertGe(yesPaid * supply, shares * yesReserve);
        assertGe(noPaid * supply, shares * noReserve);
        assertLt((yesPaid - 1) * supply, shares * yesReserve);
        assertLt((noPaid - 1) * supply, shares * noReserve);
    }

    function testEqualSidesIntoASkewedPoolComeBackWhole() public {
        pool.swapExactYesForNo(300e6, 0, address(this));
        uint256 yesBefore = market.yesToken().balanceOf(address(this));
        uint256 noBefore = market.noToken().balanceOf(address(this));
        uint256 shares = pool.addLiquidity(100e6, 100e6, 0, address(this));
        pool.removeLiquidity(shares, 0, 0, address(this));
        assertApproxEqAbs(market.yesToken().balanceOf(address(this)), yesBefore, 2);
        assertApproxEqAbs(market.noToken().balanceOf(address(this)), noBefore, 2);
    }
}

/// The dispute bond has an upper bound, so a market cannot be created that nobody can afford to dispute.
contract BondBoundV3Test is SettlementFixtureV3 {
    function setUp() public {
        _deploy();
    }

    function testCreationRefusesABondNobodyCanPost() public {
        MarketCreationParams memory p = _params("bond");
        p.proposerBond = BOND * 10 + 1;
        vm.expectRevert(ProbexFactoryV3.UnsupportedPolicy.selector);
        factory.createMarket(p);
        p.proposerBond = BOND * 10;
        factory.createMarket(p);
    }
}
