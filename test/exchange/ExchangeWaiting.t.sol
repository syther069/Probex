// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {ExchangeSettlement} from "../../src/contracts/exchange/ExchangeSettlement.sol";
import {Outcome} from "../../src/contracts/exchange/ExchangeTypes.sol";
import {ExchangeBase} from "./ExchangeBase.t.sol";

/// Time to react to a stolen key: no ruling while a result can still be disputed, and a new arbiter waits 2 days.
contract ExchangeWaitingTest is ExchangeBase {
    function setUp() public override {
        super.setUp();
        _pairs(10 * TOKEN);
        vm.warp(terms.closeTime);
    }

    /// Without it one arbiter key could dispute any proposed result and rule the opposite in the same block.
    function testNoRulingBeforeTheDisputeWindowIsOver() public {
        vm.prank(proposer);
        ex.propose(id, Outcome.NO);
        vm.prank(wallets[0]);
        ex.dispute(id);
        vm.warp(terms.closeTime + terms.disputeWindow - 1);
        vm.expectRevert(ExchangeSettlement.TooEarly.selector);
        vm.prank(arbiter);
        ex.rule(id, Outcome.YES);
        vm.warp(terms.closeTime + terms.disputeWindow);
        vm.prank(arbiter);
        ex.rule(id, Outcome.NO);
    }

    /// Without it one admin key could name a new arbiter and decide in the same block.
    function testANewArbiterHasToWaitTwoDays() public {
        address late = makeAddr("late");
        bytes32 role = ex.ARBITER_ROLE();
        vm.prank(proposer);
        ex.propose(id, Outcome.NO);
        vm.prank(wallets[0]);
        ex.dispute(id);
        vm.warp(terms.closeTime + terms.disputeWindow);
        vm.prank(admin);
        ex.grantRole(role, late);
        vm.expectRevert(ExchangeSettlement.TooEarly.selector);
        vm.prank(late);
        ex.rule(id, Outcome.YES);
        vm.warp(block.timestamp + 2 days);
        vm.prank(late);
        ex.rule(id, Outcome.NO);
    }

    /// The arbiter of the deployment never waits. Naming one again changes nothing; taking the role away and giving it back does.
    function testOnlyANewlyNamedArbiterWaits() public {
        bytes32 role = ex.ARBITER_ROLE();
        assertEq(ex.arbiterFrom(arbiter), 0);
        vm.startPrank(admin);
        ex.grantRole(role, arbiter);
        assertEq(ex.arbiterFrom(arbiter), 0);
        ex.revokeRole(role, arbiter);
        ex.grantRole(role, arbiter);
        assertEq(ex.arbiterFrom(arbiter), block.timestamp + 2 days);
        address pauser2 = makeAddr("second pauser");
        ex.grantRole(ex.PAUSER_ROLE(), pauser2);
        assertEq(ex.arbiterFrom(pauser2), 0);
        vm.stopPrank();
    }
}
