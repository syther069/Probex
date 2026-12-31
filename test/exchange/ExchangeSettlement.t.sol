// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {ExchangeSettlement} from "../../src/contracts/exchange/ExchangeSettlement.sol";
import {Order, Outcome, Status} from "../../src/contracts/exchange/ExchangeTypes.sol";
import {ExchangeBase} from "./ExchangeBase.t.sol";

contract ExchangeSettlementTest is ExchangeBase {
    address internal disputer = makeAddr("disputer");

    function setUp() public override {
        super.setUp();
        usdc.mint(disputer, 1_000 * USDC);
        vm.prank(disputer);
        usdc.approve(AT, type(uint256).max);
        _pairs(10 * TOKEN); // 0: 10 YES, 1: 10 NO
    }

    function _propose(Outcome o) internal {
        vm.warp(terms.closeTime);
        vm.prank(proposer);
        ex.propose(id, o);
    }

    function _dispute() internal {
        vm.prank(disputer);
        ex.dispute(id);
    }

    function _status() internal view returns (Status) {
        return ex.market(id).status;
    }

    function testWinnersGetOneUsdcAndAnyoneCanSendIt() public {
        _result(Outcome.YES);
        uint256 before = _money(0);
        vm.prank(address(0xBEEF));
        _payAll();
        assertEq(_money(0), before + 10 * USDC);
        assertEq(_money(1), 1_000 * USDC - 6 * USDC - 30_000);
        _payAll(); // nothing left, so nothing moves
        assertEq(_money(0), before + 10 * USDC);
        assertEq(ex.totalLocked(), 0);
        ex.sendFees();
        assertEq(usdc.balanceOf(treasury), 30_000);
        assertEq(usdc.balanceOf(AT), 0);
    }

    function testACancelledMarketPaysHalfForEveryToken() public {
        _result(Outcome.CANCELLED);
        (uint256 a, uint256 b) = (_money(0), _money(1));
        _payAll();
        assertEq(_money(0), a + 5 * USDC);
        assertEq(_money(1), b + 5 * USDC);
        assertEq(ex.totalLocked(), 0);
        _exact();
    }

    function testAWalletInTheListTwiceIsPaidOnce() public {
        _result(Outcome.NO);
        address[] memory twice = new address[](3);
        (twice[0], twice[1], twice[2]) = (wallets[1], wallets[1], address(0));
        uint256 before = _money(1);
        ex.payOut(id, twice);
        assertEq(_money(1), before + 10 * USDC);
        _exact();
    }

    function testABlockedWalletKeepsItsClaimAndTheOthersArePaid() public {
        _match(_order(3, BUY, NO, 60, 5 * TOKEN), _order(2, BUY, YES, 40, 5 * TOKEN));
        _result(Outcome.YES);
        usdc.setBlocked(wallets[0], true);
        uint256 before = _money(2);
        _payAll();
        assertEq(_money(2), before + 5 * USDC);
        assertEq(ex.unpaid(wallets[0]), 10 * USDC);
        assertEq(ex.totalLocked(), 0); // it does not use up the limits
        _exact();
        usdc.setBlocked(wallets[0], false);
        before = _money(0);
        ex.sendUnpaid(wallets[0]);
        assertEq(_money(0), before + 10 * USDC);
        _exact();
    }

    function testTooLittleGasNeverHoldsAPayoutBack() public {
        _match(_order(3, BUY, NO, 60, 5 * TOKEN), _order(2, BUY, YES, 40, 5 * TOKEN));
        _result(Outcome.CANCELLED);
        address[] memory all = new address[](4);
        for (uint256 i; i < 4; ++i) all[i] = wallets[i];
        uint256 done;
        for (uint256 gas = 25_000; gas < 300_000; gas += 700) {
            uint256 s = vm.snapshotState();
            (bool ok,) = AT.call{gas: gas}(abi.encodeCall(ex.payOut, (id, all)));
            if (ok) {
                ++done;
                assertEq(ex.totalUnpaid(), 0);
                assertEq(ex.totalLocked(), 0);
            }
            vm.revertToState(s);
        }
        assertGt(done, 20);
    }

    function testOnlyTheProposerAndOnlyInTime() public {
        vm.warp(terms.closeTime);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, operator, ex.PROPOSER_ROLE())
        );
        vm.prank(operator);
        ex.propose(id, Outcome.YES);
        vm.startPrank(proposer);
        vm.expectRevert(ExchangeSettlement.InvalidOutcome.selector);
        ex.propose(id, Outcome.NONE);
        vm.expectRevert(ExchangeSettlement.WrongStatus.selector);
        ex.propose(keccak256("never matched"), Outcome.YES);
        vm.warp(terms.closeTime - 1);
        vm.expectRevert(ExchangeSettlement.TooEarly.selector);
        ex.propose(id, Outcome.YES);
        uint256 last = terms.cancelTime - terms.disputeWindow - 48 hours;
        vm.warp(last + 1);
        vm.expectRevert(ExchangeSettlement.TooLate.selector);
        ex.propose(id, Outcome.YES);
        vm.warp(last);
        ex.propose(id, Outcome.YES);
        vm.expectRevert(ExchangeSettlement.WrongStatus.selector);
        ex.propose(id, Outcome.NO);
        vm.stopPrank();
    }

    function testDisputeWindowIsExactAndFinalizingComesRightAfterIt() public {
        _propose(Outcome.YES);
        uint256 end = block.timestamp + terms.disputeWindow;
        vm.warp(end - 1);
        vm.expectRevert(ExchangeSettlement.TooEarly.selector);
        ex.finalize(id);
        uint256 s = vm.snapshotState();
        _dispute();
        vm.revertToState(s);
        vm.warp(end);
        vm.expectRevert(ExchangeSettlement.TooLate.selector);
        vm.prank(disputer);
        ex.dispute(id);
        ex.finalize(id);
        vm.expectRevert(ExchangeSettlement.WrongStatus.selector);
        ex.finalize(id);
        assertEq(uint256(ex.market(id).outcome), uint256(Outcome.YES));
    }

    function testARulingThatDiffersReturnsTheBond() public {
        _propose(Outcome.YES);
        _dispute();
        assertEq(ex.totalBonds(), 50 * USDC);
        _exact();
        vm.expectRevert(ExchangeSettlement.WrongStatus.selector);
        ex.finalize(id);
        vm.warp(block.timestamp + terms.disputeWindow);
        vm.expectRevert();
        vm.prank(admin);
        ex.rule(id, Outcome.NO);
        vm.prank(arbiter);
        ex.rule(id, Outcome.NO);
        assertEq(usdc.balanceOf(disputer), 1_000 * USDC);
        _payAll();
        assertEq(_money(1), 1_000 * USDC - 6 * USDC - 30_000 + 10 * USDC);
        _exact();
    }

    function testARulingThatConfirmsSendsTheBondToTheFees() public {
        _propose(Outcome.YES);
        _dispute();
        usdc.setBlocked(treasury, true); // a blocked treasury cannot stop the ruling
        vm.warp(block.timestamp + terms.disputeWindow);
        vm.prank(arbiter);
        ex.rule(id, Outcome.YES);
        assertEq(ex.feesOwed(), 50 * USDC + 30_000);
        assertEq(ex.totalBonds(), 0);
        _payAll();
        _exact();
        usdc.setBlocked(treasury, false);
        ex.sendFees();
        assertEq(usdc.balanceOf(AT), 0);
    }

    function testABlockedDisputerDoesNotStopTheRuling() public {
        _propose(Outcome.YES);
        _dispute();
        usdc.setBlocked(disputer, true);
        vm.warp(block.timestamp + terms.disputeWindow);
        vm.prank(arbiter);
        ex.rule(id, Outcome.CANCELLED);
        assertEq(uint256(_status()), uint256(Status.FINAL));
        assertEq(ex.unpaid(disputer), 50 * USDC);
        _exact();
    }

    function testNobodySettlesSoAnyoneCancels() public {
        vm.warp(terms.cancelTime - 1);
        vm.expectRevert(ExchangeSettlement.TooEarly.selector);
        ex.cancelExpired(id);
        vm.warp(terms.cancelTime);
        ex.cancelExpired(id);
        vm.expectRevert(ExchangeSettlement.WrongStatus.selector);
        ex.cancelExpired(id);
        _payAll();
        assertEq(ex.totalLocked(), 0);
        vm.expectRevert(ExchangeSettlement.NothingToDo.selector);
        vm.prank(arbiter);
        ex.releaseHeldBond(id, true); // there was no dispute, so no bond
    }

    function testAProposedResultCanNeverBeCancelledAway() public {
        _propose(Outcome.YES);
        vm.warp(terms.cancelTime + 100 days);
        vm.expectRevert(ExchangeSettlement.WrongStatus.selector);
        ex.cancelExpired(id);
        ex.finalize(id);
        assertEq(uint256(ex.market(id).outcome), uint256(Outcome.YES));
    }

    function testAnUndecidedDisputeIsCancelledAndItsBondIsHeld() public {
        _propose(Outcome.YES);
        _dispute();
        vm.warp(terms.cancelTime);
        ex.cancelExpired(id);
        _payAll();
        assertEq(ex.totalBonds(), 50 * USDC);
        _exact();
        vm.expectRevert(ExchangeSettlement.TooEarly.selector);
        ex.releaseHeldBond(id, true);
        uint256 s = vm.snapshotState();
        vm.prank(arbiter);
        ex.releaseHeldBond(id, false);
        assertEq(ex.feesOwed(), 50 * USDC + 30_000);
        _exact();
        vm.expectRevert(ExchangeSettlement.NothingToDo.selector);
        vm.prank(arbiter);
        ex.releaseHeldBond(id, true);
        vm.revertToState(s);
        vm.warp(terms.cancelTime + 30 days);
        vm.expectRevert(ExchangeSettlement.TooEarly.selector);
        ex.releaseHeldBond(id, false); // a stranger can only send it back
        ex.releaseHeldBond(id, true);
        assertEq(usdc.balanceOf(disputer), 1_000 * USDC);
        _exact();
    }

    function testNoMatchMergeOrSecondResultAfterTheEnd() public {
        _match(_order(0, BUY, NO, 70, TOKEN), _order(2, BUY, YES, 30, TOKEN));
        vm.expectRevert(ExchangeSettlement.WrongStatus.selector);
        ex.payOut(id, new address[](0));
        _result(Outcome.YES);
        vm.expectRevert(ExchangeSettlement.WrongStatus.selector);
        vm.prank(wallets[0]);
        ex.merge(id, uint128(TOKEN));
        vm.expectRevert(ExchangeSettlement.WrongStatus.selector);
        vm.prank(proposer);
        ex.propose(id, Outcome.NO);
        vm.expectRevert(ExchangeSettlement.WrongStatus.selector);
        vm.prank(arbiter);
        ex.rule(id, Outcome.NO);
    }
}
