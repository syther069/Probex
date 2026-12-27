// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {ExchangeAccess} from "../../src/contracts/exchange/ExchangeAccess.sol";
import {ProbexExchange} from "../../src/contracts/exchange/ProbexExchange.sol";
import {ExchangeBase} from "./ExchangeBase.t.sol";

contract ExchangeAccessTest is ExchangeBase {
    function _l(uint128 a, uint128 b, uint128 c) internal pure returns (ExchangeAccess.Limits memory) {
        return ExchangeAccess.Limits(a, b, c);
    }

    function _limits() internal view returns (uint256, uint256, uint256) {
        return ex.limits();
    }

    function testTheDeployingWalletHasNoRole() public {
        ProbexExchange fresh = new ProbexExchange(_setup());
        bytes32[5] memory roles =
            [bytes32(0), fresh.OPERATOR_ROLE(), fresh.PROPOSER_ROLE(), fresh.ARBITER_ROLE(), fresh.PAUSER_ROLE()];
        for (uint256 i; i < 5; ++i) assertFalse(fresh.hasRole(roles[i], address(this)));
        assertEq(fresh.defaultAdmin(), admin);
    }

    function testRefusesABadSetup() public {
        for (uint256 i; i < 14; ++i) {
            ExchangeAccess.Setup memory s = _setup();
            if (i == 0) s.usdc = address(1);
            if (i == 1) s.operator = address(0);
            if (i == 2) s.proposer = address(0);
            if (i == 3) s.arbiter = address(0);
            if (i == 4) s.pauser = address(0);
            if (i == 5) s.treasury = address(0);
            if (i == 6) s.operator = s.admin;
            if (i == 7) s.arbiter = s.proposer;
            if (i == 8) s.arbiter = s.operator;
            if (i == 9) s.limits.order = 0;
            if (i == 10) s.limits.market = s.limits.total + 1;
            if (i == 11) s.limits.total = s.hardLimits.total + 1;
            if (i == 12) s.admin = address(0);
            if (i == 13) s.arbiter = s.admin;
            vm.expectRevert();
            new ProbexExchange(s);
        }
    }

    function testLimitsGoDownAtOnceAndUpOnlyAfterTwoDays() public {
        vm.prank(pauser);
        ex.lowerLimits(_l(50e6, 500e6, 800e6));
        (uint256 a, uint256 b, uint256 c) = _limits();
        assertEq(a + b + c, 1_350e6);
        vm.prank(pauser);
        vm.expectRevert(ExchangeAccess.InvalidSetup.selector);
        ex.lowerLimits(_l(51e6, 500e6, 800e6));
        vm.expectRevert();
        vm.prank(pauser);
        ex.scheduleLimitRaise(_l(100e6, 1_000e6, 1_000e6));
        vm.startPrank(admin);
        vm.expectRevert(ExchangeAccess.InvalidSetup.selector);
        ex.scheduleLimitRaise(_l(500e6, 5_000e6, 50_000e6 + 1));
        ex.scheduleLimitRaise(_l(500e6, 5_000e6, 50_000e6));
        vm.warp(block.timestamp + 2 days - 1);
        vm.expectRevert(ExchangeAccess.NotReady.selector);
        ex.applyLimitRaise();
        vm.warp(block.timestamp + 1);
        ex.applyLimitRaise();
        (, b, c) = _limits();
        assertEq(b + c, 55_000e6);
        vm.expectRevert(ExchangeAccess.NotReady.selector);
        ex.applyLimitRaise();
        ex.scheduleLimitRaise(_l(500e6, 5_000e6, 50_000e6));
        vm.stopPrank();
        // Lowering drops a raise that waits, so it cannot come back by itself.
        vm.prank(pauser);
        ex.lowerLimits(_l(10e6, 10e6, 10e6));
        vm.warp(block.timestamp + 3 days);
        vm.prank(admin);
        vm.expectRevert(ExchangeAccess.NotReady.selector);
        ex.applyLimitRaise();
    }

    function testTheTreasuryChangesOnlyWhenTheNewOneAccepts() public {
        address next = makeAddr("next treasury");
        vm.expectRevert();
        ex.scheduleTreasury(next);
        vm.startPrank(admin);
        vm.expectRevert(ExchangeAccess.InvalidSetup.selector);
        ex.scheduleTreasury(AT);
        ex.scheduleTreasury(next);
        vm.stopPrank();
        vm.prank(next);
        vm.expectRevert(ExchangeAccess.NotReady.selector);
        ex.acceptTreasury();
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(ExchangeAccess.NotPendingTreasury.selector);
        ex.acceptTreasury();
        vm.prank(next);
        ex.acceptTreasury();
        assertEq(ex.treasury(), next);
    }

    function testAnArbiterCanNeverAlsoProposeOrMatch() public {
        bytes32[2] memory other = [ex.PROPOSER_ROLE(), ex.OPERATOR_ROLE()];
        bytes32 arbiterRole = ex.ARBITER_ROLE();
        vm.startPrank(admin);
        for (uint256 i; i < 2; ++i) {
            vm.expectRevert(ExchangeAccess.RolesConflict.selector);
            ex.grantRole(other[i], arbiter);
        }
        vm.expectRevert(ExchangeAccess.RolesConflict.selector);
        ex.grantRole(arbiterRole, proposer);
        vm.expectRevert(ExchangeAccess.RolesConflict.selector);
        ex.grantRole(arbiterRole, operator);
        // A stolen key is replaced at once.
        ex.revokeRole(other[0], proposer);
        ex.grantRole(other[0], makeAddr("new proposer"));
        vm.stopPrank();
    }
}
