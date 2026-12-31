// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ExchangeAccess} from "../../src/contracts/exchange/ExchangeAccess.sol";
import {ExchangeSettlement} from "../../src/contracts/exchange/ExchangeSettlement.sol";
import {Market, Order, Outcome, Refusal, Status} from "../../src/contracts/exchange/ExchangeTypes.sol";
import {ProbexExchange} from "../../src/contracts/exchange/ProbexExchange.sol";
import {ExchangeBase, TestUsdc} from "./ExchangeBase.t.sol";

/// Says yes to every signature.
contract YesWallet {
    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        return IERC1271.isValidSignature.selector;
    }
}

/// Says yes once, as far as a wallet can: the answer changes when its first order was filled.
contract MoodyWallet {
    ProbexExchange private immutable ex;
    bytes32 private watched;

    constructor(ProbexExchange ex_, TestUsdc usdc) {
        ex = ex_;
        usdc.approve(address(ex_), type(uint256).max);
    }

    function watch(bytes32 orderHash) external {
        watched = orderHash;
    }

    function isValidSignature(bytes32, bytes calldata) external view returns (bytes4) {
        return ex.filled(watched) == 0 ? IERC1271.isValidSignature.selector : bytes4(0);
    }
}

/// Refuses with a revert that carries the right answer.
contract RevertingWallet {
    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        bytes32 yes = bytes32(IERC1271.isValidSignature.selector);
        assembly {
            mstore(0, yes)
            revert(0, 32)
        }
    }
}

/// What the review of December 2026 found untested. Each test here stops a planted mistake or shows an edge.
contract ExchangeReviewTest is ExchangeBase {
    address internal stranger = makeAddr("stranger");

    function _propose(Outcome o) internal {
        vm.warp(terms.closeTime);
        vm.prank(proposer);
        ex.propose(id, o);
    }

    function _dispute(uint256 who) internal {
        vm.prank(wallets[who]);
        ex.dispute(id);
    }

    // ---------------------------------------------------------------- terms

    function _opens(bool allowed) internal {
        id = ex.marketIdOf(terms);
        Order memory taker = _order(1, BUY, NO, 60, TOKEN);
        taker.maxFeeBps = type(uint16).max;
        Order memory maker = _order(0, BUY, YES, 40, TOKEN);
        uint256 s = vm.snapshotState();
        if (allowed) _match(taker, maker);
        else _refused(taker, _one(maker), abi.encodeWithSelector(ProbexExchange.InvalidMarket.selector));
        vm.revertToState(s);
        terms = _terms("example market");
    }

    function testEveryBoundOfTheTermsIsExact() public {
        terms.termsHash = 0;
        _opens(false);
        terms.closeTime = terms.tradingEnds;
        _opens(true);
        terms.tradingEnds = terms.closeTime + 1;
        _opens(false);
        for (uint64 over; over < 2; ++over) {
            bool ok = over == 0;
            terms.closeTime = uint64(START + 366 days) + over;
            terms.cancelTime = terms.closeTime + 10 days;
            _opens(ok);
            terms.cancelTime = terms.closeTime + 24 hours + 24 hours + 48 hours - over;
            _opens(ok);
            terms.cancelTime = terms.closeTime + 30 days + over;
            _opens(ok);
            terms.disputeWindow = 24 hours - over;
            _opens(ok);
            terms.disputeWindow = 7 days + over;
            terms.cancelTime = terms.closeTime + 20 days;
            _opens(ok);
            terms.bond = 25e6 - over;
            _opens(ok);
            terms.bond = 500e6 + over;
            _opens(ok);
            terms.feeBps = uint16(200 + over);
            _opens(ok);
        }
    }

    function testTheLargestNumbersInTheTermsAreRefusedAndNeverOverflow() public {
        uint64 most = type(uint64).max;
        (terms.tradingEnds, terms.closeTime, terms.cancelTime) = (most, most, most);
        _opens(false);
        terms.closeTime = most;
        _opens(false);
        terms.cancelTime = most;
        _opens(false);
        terms.disputeWindow = most;
        _opens(false);
        terms.bond = type(uint128).max;
        _opens(false);
        terms.feeBps = type(uint16).max;
        _opens(false);
    }

    // ---------------------------------------------------------------- events the server reads

    function testAMatchTellsWhoDidWhat() public {
        _pairs(10 * TOKEN);
        Order memory maker = _order(2, BUY, YES, 45, 2 * TOKEN);
        Order memory second = _order(3, BUY, YES, 44, 2 * TOKEN);
        Order memory taker = _order(0, SELL, YES, 40, 4 * TOKEN);
        (bytes32 m, bytes32 n, bytes32 t) = (ex.hashOrder(maker), ex.hashOrder(second), ex.hashOrder(taker));
        vm.expectEmit(AT);
        emit ProbexExchange.Matched(id, wallets[2], wallets[0], m, t, BUY, YES, SELL, YES, 45, 2 * TOKEN, 4_500);
        vm.expectEmit(AT);
        emit ProbexExchange.Matched(id, wallets[3], wallets[0], n, t, BUY, YES, SELL, YES, 44, 2 * TOKEN, 4_400);
        _match(taker, _two(maker, second));
        // A new pair: the two sides differ, and the event names each.
        maker = _order(0, BUY, NO, 45, 2 * TOKEN);
        taker = _order(1, BUY, YES, 60, 2 * TOKEN);
        (m, t) = (ex.hashOrder(maker), ex.hashOrder(taker));
        vm.expectEmit(AT);
        emit ProbexExchange.Matched(id, wallets[0], wallets[1], m, t, BUY, NO, BUY, YES, 45, 2 * TOKEN, 5_500);
        _match(taker, maker);
    }

    function testASkippedOrderTellsItsReason() public {
        Order memory late = _order(0, BUY, YES, 40, TOKEN);
        late.expiry = uint64(block.timestamp);
        bytes32 h = ex.hashOrder(late);
        vm.expectEmit(AT);
        emit ProbexExchange.OrderSkipped(h, Refusal.EXPIRED);
        _match(_order(1, BUY, NO, 60, TOKEN), _two(late, _order(0, BUY, YES, 40, TOKEN)));
    }

    function testCancellingAllTellsTheNewEpoch() public {
        vm.expectEmit(AT);
        emit ProbexExchange.AllOrdersCancelled(wallets[0], 1);
        vm.prank(wallets[0]);
        ex.cancelAllOrders();
        assertEq(ex.epochOf(wallets[0]), 1);
    }

    function testPayoutsAndHeldPaymentsTellTheirAmounts() public {
        _pairs(10 * TOKEN);
        _match(_order(3, BUY, NO, 60, 3 * TOKEN), _order(1, BUY, YES, 40, 3 * TOKEN)); // 1 holds 3 YES and 10 NO
        _result(Outcome.NO);
        usdc.setBlocked(wallets[1], true);
        address[] memory one = new address[](1);
        one[0] = wallets[1];
        vm.expectEmit(AT);
        emit ExchangeSettlement.PaymentHeld(wallets[1], 10 * USDC);
        vm.expectEmit(AT);
        emit ExchangeSettlement.PaidOut(id, wallets[1], 3 * TOKEN, 10 * TOKEN, 10 * USDC);
        ex.payOut(id, one);
        assertEq(ex.market(id).locked, 3 * USDC, "what is left for the other winner");
        uint256 fees = ex.feesOwed();
        vm.expectEmit(AT);
        emit ExchangeSettlement.FeesSent(treasury, fees);
        ex.sendFees();
    }

    function testTheEventsOfABondSayWhereItWent() public {
        _pairs(10 * TOKEN);
        vm.warp(terms.closeTime);
        vm.expectEmit(AT);
        emit ExchangeSettlement.OutcomeProposed(id, Outcome.YES, uint64(block.timestamp + 24 hours), proposer);
        vm.prank(proposer);
        ex.propose(id, Outcome.YES);
        _dispute(2);
        vm.warp(block.timestamp + 24 hours);
        uint256 s = vm.snapshotState();
        vm.expectEmit(AT);
        emit ExchangeSettlement.BondLost(id, wallets[2], 50e6);
        vm.prank(arbiter);
        ex.rule(id, Outcome.YES);
        vm.revertToState(s);
        vm.expectEmit(AT);
        emit ExchangeSettlement.BondReturned(id, wallets[2], 50e6);
        vm.prank(arbiter);
        ex.rule(id, Outcome.NO);
    }

    // ---------------------------------------------------------------- results

    function testOnlyOneDisputeAndNoRulingWithoutOne() public {
        _pairs(10 * TOKEN);
        _propose(Outcome.YES);
        vm.expectRevert(ExchangeSettlement.WrongStatus.selector);
        vm.prank(arbiter);
        ex.rule(id, Outcome.NO);
        _dispute(2);
        vm.expectRevert(ExchangeSettlement.WrongStatus.selector);
        _dispute(3);
        assertEq(ex.market(id).disputer, wallets[2]);
        assertEq(ex.totalBonds(), 50e6);
        vm.warp(block.timestamp + 24 hours);
        vm.expectRevert(ExchangeSettlement.InvalidOutcome.selector);
        vm.prank(arbiter);
        ex.rule(id, Outcome.NONE);
    }

    /// The last proposal, disputed in its last second, still leaves the arbiter 48 hours and one second.
    function testTheLatestDisputeLeavesTheArbiterItsWholeTime() public {
        _pairs(10 * TOKEN);
        vm.warp(terms.cancelTime - terms.disputeWindow - 48 hours);
        vm.prank(proposer);
        ex.propose(id, Outcome.YES);
        vm.warp(block.timestamp + terms.disputeWindow - 1);
        _dispute(2);
        vm.warp(terms.cancelTime - 1);
        vm.expectRevert(ExchangeSettlement.TooEarly.selector);
        ex.cancelExpired(id);
        vm.prank(arbiter);
        ex.rule(id, Outcome.NO);
        assertEq(uint256(ex.market(id).outcome), uint256(Outcome.NO));
    }

    function testAHeldBondIsFreeExactlyAfterThirtyDays() public {
        _pairs(10 * TOKEN);
        _propose(Outcome.YES);
        _dispute(2);
        vm.warp(terms.cancelTime);
        ex.cancelExpired(id);
        vm.warp(terms.cancelTime + 30 days - 1);
        vm.expectRevert(ExchangeSettlement.TooEarly.selector);
        ex.releaseHeldBond(id, true);
        vm.warp(terms.cancelTime + 30 days);
        uint256 before = _money(2);
        vm.prank(stranger);
        ex.releaseHeldBond(id, true);
        assertEq(_money(2), before + 50e6);
        _exact();
    }

    /// Nobody at Probex is needed: without any role left, everybody still gets the USDC out.
    function testWithoutAnyRoleAllUsdcStillComesOut() public {
        _pairs(10 * TOKEN);
        _propose(Outcome.YES);
        _dispute(2);
        vm.startPrank(admin);
        ex.revokeRole(ex.OPERATOR_ROLE(), operator);
        ex.revokeRole(ex.PROPOSER_ROLE(), proposer);
        ex.revokeRole(ex.ARBITER_ROLE(), arbiter);
        ex.revokeRole(ex.PAUSER_ROLE(), pauser);
        ex.beginDefaultAdminTransfer(address(0));
        vm.warp(block.timestamp + 2 days + 1);
        ex.renounceRole(ex.DEFAULT_ADMIN_ROLE(), admin);
        vm.stopPrank();
        vm.warp(terms.cancelTime);
        vm.startPrank(stranger);
        ex.cancelExpired(id);
        _payAll();
        vm.warp(block.timestamp + 30 days);
        ex.releaseHeldBond(id, true);
        ex.sendFees();
        vm.stopPrank();
        assertEq(usdc.balanceOf(AT), 0);
        assertEq(usdc.balanceOf(stranger), 0);
    }

    // ---------------------------------------------------------------- payments

    function testTwoHeldPaymentsAddUpAndOnlyTheirOwnerGetsThem() public {
        _pairs(10 * TOKEN);
        usdc.setBlocked(wallets[0], true);
        _match(_order(2, BUY, YES, 50, 2 * TOKEN), _order(0, SELL, YES, 50, 2 * TOKEN));
        _match(_order(2, BUY, YES, 50, 4 * TOKEN), _order(0, SELL, YES, 50, 4 * TOKEN));
        assertEq(ex.unpaid(wallets[0]), 3 * USDC);
        _exact();
        usdc.setBlocked(wallets[0], false);
        uint256 before = _money(0);
        vm.startPrank(stranger);
        ex.sendUnpaid(wallets[0]);
        vm.expectRevert(ExchangeSettlement.NothingToDo.selector);
        ex.sendUnpaid(wallets[0]);
        uint256 fees = ex.feesOwed();
        ex.sendFees();
        vm.stopPrank();
        assertEq(_money(0), before + 3 * USDC);
        assertEq(usdc.balanceOf(treasury), fees);
        assertEq(usdc.balanceOf(stranger), 0);
        _exact();
    }

    /// While USDC refuses the exchange itself, results go on, everybody's money is written down, and it leaves later.
    function testABlockedExchangeKeepsEverybodysClaim() public {
        _pairs(10 * TOKEN);
        _result(Outcome.CANCELLED);
        usdc.setBlocked(AT, true);
        _payAll();
        assertEq(ex.unpaid(wallets[0]), 5 * USDC);
        assertEq(ex.unpaid(wallets[1]), 5 * USDC);
        _exact();
        usdc.setBlocked(AT, false);
        ex.sendUnpaid(wallets[0]);
        ex.sendUnpaid(wallets[1]);
        ex.sendFees();
        assertEq(usdc.balanceOf(AT), 0);
    }

    /// A call back during a payout, a payment, a dispute or a merge reaches nothing that moves USDC.
    function testNoCallBackWhileUsdcMoves() public {
        _pairs(10 * TOKEN);
        _match(_order(0, BUY, NO, 60, 2 * TOKEN), _order(1, BUY, YES, 40, 2 * TOKEN));
        bytes memory again = abi.encodeCall(ex.sendFees, ());
        uint256 fees = ex.feesOwed();
        usdc.setHook(AT, again);
        vm.prank(wallets[0]);
        ex.merge(id, uint128(TOKEN));
        assertFalse(usdc.hookOk(), "merge");
        _propose(Outcome.YES);
        usdc.setHook(AT, again);
        _dispute(2);
        assertFalse(usdc.hookOk(), "dispute");
        vm.warp(block.timestamp + 24 hours);
        usdc.setHook(AT, again);
        vm.prank(arbiter);
        ex.rule(id, Outcome.NO);
        assertFalse(usdc.hookOk(), "ruling");
        usdc.setHook(AT, again);
        _payAll();
        assertFalse(usdc.hookOk(), "payout");
        assertEq(ex.feesOwed(), fees);
        _exact();
    }

    // ---------------------------------------------------------------- signatures

    function testNobodyCancelsAnothersOrder() public {
        Order memory o = _order(0, BUY, YES, 40, TOKEN);
        vm.expectRevert(ProbexExchange.NotYourOrder.selector);
        vm.prank(wallets[1]);
        ex.cancelOrder(o);
    }

    function testASmartWalletThatRevertsWithTheRightAnswerIsRefused() public {
        address w = address(new RevertingWallet());
        Order memory o = _order(0, BUY, YES, 40, TOKEN);
        o.wallet = w;
        bytes32 h = ex.hashOrder(o);
        Order memory taker = _order(1, BUY, NO, 60, TOKEN);
        bytes memory sig = _sign(taker);
        vm.expectRevert(ProbexExchange.NothingMatched.selector);
        vm.prank(operator);
        ex.matchOrders(terms, taker, sig, _one(o), new bytes[](1));
        assertEq(ex.filled(h), 0);
    }

    /// A smart wallet that changes its mind inside one list is only skipped from then on.
    function testASmartWalletThatChangesItsMindIsSkipped() public {
        MoodyWallet w = new MoodyWallet(ex, usdc);
        usdc.mint(address(w), 100 * USDC);
        Order memory first = _order(0, BUY, YES, 40, TOKEN);
        first.wallet = address(w);
        Order memory second = _order(0, BUY, YES, 40, TOKEN);
        second.wallet = address(w);
        w.watch(ex.hashOrder(first));
        Order memory taker = _order(1, BUY, NO, 60, 2 * TOKEN);
        bytes memory sig = _sign(taker);
        vm.prank(operator);
        ex.matchOrders(terms, taker, sig, _two(first, second), new bytes[](2));
        assertEq(ex.filled(ex.hashOrder(first)), TOKEN);
        assertEq(ex.filled(ex.hashOrder(second)), 0);
        assertEq(usdc.balanceOf(address(w)), 100 * USDC - 400_000);
        _exact();
    }

    /// EIP-7702: a normal wallet that also has code signs as before.
    function testAWalletWithDelegatedCodeStillSignsWithItsKey() public {
        vm.signAndAttachDelegation(address(new RevertingWallet()), keys[0]);
        Order memory maker = _order(0, BUY, YES, 40, TOKEN);
        _match(_order(1, BUY, NO, 60, TOKEN), maker);
        assertGt(wallets[0].code.length, 0);
        assertEq(ex.filled(ex.hashOrder(maker)), TOKEN);
    }

    function testAnOrderSignedForAnotherExchangeIsRefused() public {
        ProbexExchange other = new ProbexExchange(_setup());
        Order memory maker = _order(0, BUY, YES, 40, TOKEN);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(keys[0], other.digestOf(maker));
        bytes[] memory sigs = new bytes[](1);
        sigs[0] = abi.encodePacked(r, s, v);
        Order memory taker = _order(1, BUY, NO, 60, TOKEN);
        bytes memory sig = _sign(taker);
        vm.expectRevert(ProbexExchange.NothingMatched.selector);
        vm.prank(operator);
        ex.matchOrders(terms, taker, sig, _one(maker), sigs);
    }

    /// Whatever the operator chooses, nobody pays more or gets less than signed.
    function testFuzzNobodyPaysMoreOrGetsLessThanSigned(uint8 a, uint8 b, uint16 x, uint16 y, uint8 kind, uint8 feePick) public {
        terms.feeBps = uint16([0, 1, 33, 100, 200][feePick % 5]);
        id = ex.marketIdOf(terms);
        _wide(0);
        _wide(1);
        bool buy = kind % 2 == 0;
        bool pair = kind % 4 < 2;
        Order memory t = _order(0, buy, YES, uint8(1 + a % 99), (1 + uint256(x) % 1_000) * 10_000);
        Order memory m = _order(1, pair ? buy : !buy, pair ? NO : YES, uint8(1 + b % 99), (1 + uint256(y) % 1_000) * 10_000);
        t.maxFeeBps = 200;
        uint256[2] memory before = [_money(0), _money(1)];
        bytes memory sig = _sign(t);
        bytes[] memory sigs = _signAll(_one(m));
        vm.prank(operator);
        try ex.matchOrders(terms, t, sig, _one(m), sigs) {}
        catch {
            return;
        }
        uint256 n = ex.filled(ex.hashOrder(t));
        uint256 worst = n * t.priceCents / 100;
        // The fee is on what is really paid, rounded up by less than one unit.
        if (buy) assertLe((before[0] - _money(0)) * 10_000, worst * (10_000 + terms.feeBps) + 9_999);
        else assertGe((_money(0) - before[0]) * 10_000 + 9_999, worst * (10_000 - uint256(terms.feeBps)));
        assertEq(m.buy ? before[1] - _money(1) : _money(1) - before[1], n * m.priceCents / 100, "the waiting order's own price");
        _exact();
    }

    /// Gives a wallet 20 YES and 20 NO of the market in use.
    function _wide(uint256 who) internal {
        Order memory t = _order(who, BUY, YES, 50, 20 * TOKEN);
        t.maxFeeBps = 200;
        _match(t, _order(2, BUY, NO, 50, 20 * TOKEN));
        t = _order(who, BUY, NO, 50, 20 * TOKEN);
        t.maxFeeBps = 200;
        _match(t, _order(2, BUY, YES, 50, 20 * TOKEN));
    }

    // ---------------------------------------------------------------- what is fixed at deployment

    function testEveryMissingOrDoubleRoleAtDeploymentIsRefused() public {
        for (uint256 i; i < 15; ++i) {
            ExchangeAccess.Setup memory s = _setup();
            if (i == 0) s.operator = address(0);
            if (i == 1) s.proposer = address(0);
            if (i == 2) s.arbiter = address(0);
            if (i == 3) s.pauser = address(0);
            if (i == 4) s.treasury = address(0);
            if (i == 5) s.treasury = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
            if (i == 6) s.operator = admin;
            if (i == 7) s.proposer = admin;
            if (i == 8) s.arbiter = admin;
            if (i == 9) s.pauser = admin;
            if (i == 10) s.limits.order = s.hardLimits.order + 1;
            if (i == 11) (s.hardLimits.market, s.limits.market) = (s.hardLimits.total + 1, s.limits.order);
            if (i == 12) s.limits.order = 0;
            if (i == 13) s.usdc = stranger;
            if (i == 14) s.usdc = address(new Eighteen());
            vm.expectRevert(ExchangeAccess.InvalidSetup.selector);
            new ProbexExchange(s);
        }
    }

    /// Every protected function refuses every wallet but its own, the other roles included.
    function testEveryProtectedFunctionRefusesEverybodyElse() public {
        ExchangeAccess.Limits memory less = ExchangeAccess.Limits(1e6, 1e6, 1e6);
        vm.prank(admin);
        ex.scheduleLimitRaise(less);
        bytes32 none = ex.DEFAULT_ADMIN_ROLE();
        bytes[12] memory calls = [
            abi.encodeCall(ex.setPaused, (true)),
            abi.encodeCall(ex.setMarketPaused, (id, true)),
            abi.encodeCall(ex.lowerLimits, (less)),
            abi.encodeCall(ex.scheduleLimitRaise, (less)),
            abi.encodeCall(ex.cancelLimitRaise, ()),
            abi.encodeCall(ex.applyLimitRaise, ()),
            abi.encodeCall(ex.scheduleTreasury, (stranger)),
            abi.encodeCall(ex.grantRole, (ex.ARBITER_ROLE(), stranger)),
            abi.encodeCall(ex.propose, (id, Outcome.YES)),
            abi.encodeCall(ex.rule, (id, Outcome.YES)),
            abi.encodeCall(ex.beginDefaultAdminTransfer, (stranger)),
            abi.encodeCall(ex.revokeRole, (ex.PAUSER_ROLE(), pauser))
        ];
        bytes32[12] memory needs = [
            ex.PAUSER_ROLE(), ex.PAUSER_ROLE(), ex.PAUSER_ROLE(), none, none, none, none, none, ex.PROPOSER_ROLE(), ex.ARBITER_ROLE(),
            none, none
        ];
        address[7] memory who = [admin, operator, proposer, arbiter, pauser, treasury, stranger];
        for (uint256 c; c < calls.length; ++c) {
            for (uint256 w; w < who.length; ++w) {
                if (ex.hasRole(needs[c], who[w])) continue;
                vm.prank(who[w]);
                (bool ok, bytes memory why) = AT.call(calls[c]);
                assertFalse(ok, vm.toString(c));
                assertEq(why, abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, who[w], needs[c]));
            }
        }
    }

    function testEveryWaitOfTheAdminIsExact() public {
        ExchangeAccess.Limits memory more = ExchangeAccess.Limits(200e6, 2_000e6, 2_000e6);
        vm.startPrank(admin);
        vm.expectRevert(ExchangeAccess.NotReady.selector);
        ex.applyLimitRaise();
        ex.scheduleLimitRaise(more);
        ex.scheduleTreasury(stranger);
        vm.stopPrank();
        vm.warp(block.timestamp + 2 days - 1);
        vm.expectRevert(ExchangeAccess.NotReady.selector);
        vm.prank(admin);
        ex.applyLimitRaise();
        vm.expectRevert(ExchangeAccess.NotReady.selector);
        vm.prank(stranger);
        ex.acceptTreasury();
        vm.warp(block.timestamp + 1);
        vm.prank(admin);
        ex.applyLimitRaise();
        vm.prank(stranger);
        ex.acceptTreasury();
        assertEq(ex.treasury(), stranger);
        vm.expectRevert(ExchangeAccess.NotReady.selector);
        vm.prank(admin);
        ex.applyLimitRaise();
        vm.expectRevert(ExchangeAccess.InvalidSetup.selector);
        vm.prank(admin);
        ex.scheduleTreasury(AT);
    }
}

contract Eighteen {
    function decimals() external pure returns (uint8) {
        return 18;
    }
}
