// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {ExchangeAccess} from "../../src/contracts/exchange/ExchangeAccess.sol";
import {Outcome} from "../../src/contracts/exchange/ExchangeTypes.sol";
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
        for (uint256 i; i < 17; ++i) {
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
            if (i == 14) s.proposer = s.operator;
            if (i == 15) s.pauser = s.operator;
            if (i == 16) s.pauser = s.arbiter;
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

    /// Matching, proposing, ruling and pausing are four wallets, whoever hands out the roles.
    function testNoWalletCanEverHoldTwoOfTheFourRoles() public {
        bytes32[4] memory roles = [ex.OPERATOR_ROLE(), ex.PROPOSER_ROLE(), ex.ARBITER_ROLE(), ex.PAUSER_ROLE()];
        address[4] memory who = [operator, proposer, arbiter, pauser];
        vm.startPrank(admin);
        for (uint256 i; i < 4; ++i) {
            for (uint256 j; j < 4; ++j) {
                if (i == j) continue;
                vm.expectRevert(ExchangeAccess.RolesConflict.selector);
                ex.grantRole(roles[j], who[i]);
            }
        }
        // A stolen key is replaced at once, and a wallet that gave up its role can get another one.
        ex.revokeRole(roles[1], proposer);
        ex.grantRole(roles[1], makeAddr("new proposer"));
        ex.grantRole(roles[3], proposer);
        vm.stopPrank();
    }

    /// The match operator cannot decide a result, and whatever it pays out goes to the holders.
    function testTheOperatorCannotDecideAResultOrSendMoneyElsewhere() public {
        _pairs(10 * TOKEN); // 0 has YES, 1 has NO
        vm.warp(terms.closeTime);
        vm.startPrank(operator);
        vm.expectRevert();
        ex.propose(id, Outcome.YES);
        vm.expectRevert();
        ex.finalize(id); // nothing was proposed
        vm.stopPrank();
        vm.prank(proposer);
        ex.propose(id, Outcome.YES);
        vm.startPrank(operator);
        vm.expectRevert();
        ex.finalize(id); // the dispute time is not over
        vm.expectRevert();
        ex.rule(id, Outcome.NO);
        vm.warp(block.timestamp + terms.disputeWindow);
        ex.finalize(id);
        address[] memory list = new address[](3);
        (list[0], list[1], list[2]) = (operator, wallets[0], wallets[1]);
        uint256 before = _money(0);
        ex.payOut(id, list);
        ex.sendFees();
        vm.stopPrank();
        assertEq(uint256(ex.market(id).outcome), uint256(Outcome.YES));
        assertEq(usdc.balanceOf(operator), 0);
        assertEq(_money(0), before + 10 * USDC);
        assertEq(usdc.balanceOf(treasury), 30_000);
        assertEq(usdc.balanceOf(AT), 0);
    }
}
