// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;
import {console2} from "forge-std/console2.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ExchangeAccess} from "../../src/contracts/exchange/ExchangeAccess.sol";
import {ExchangeSettlement} from "../../src/contracts/exchange/ExchangeSettlement.sol";
import {Market, Order, Outcome, Refusal, Status} from "../../src/contracts/exchange/ExchangeTypes.sol";
import {ProbexExchange} from "../../src/contracts/exchange/ProbexExchange.sol";
import {ExchangeBase} from "./ExchangeBase.t.sol";

contract Euro is ERC20 { constructor() ERC20("EURC", "EURC") {} function decimals() public pure override returns (uint8) { return 6; } }

contract Suspicions is ExchangeBase {
    // wallet 0 = attacker, 1 = honest. 0 buys the losing YES at 1 cent; 1 paid 99.
    function _cheap(uint256 n) internal { for (uint256 i; i < n; ++i) _match(_order(1, BUY, NO, 99, 100 * TOKEN), _order(0, BUY, YES, 1, 100 * TOKEN)); }
    function _pay2() internal { address[] memory a = new address[](2); (a[0], a[1]) = (wallets[0], wallets[1]); ex.payOut(id, a); }

    function test1_arbiterAlone() public {
        _cheap(9);
        uint256 start = _money(0);
        vm.warp(terms.closeTime);
        vm.prank(proposer); ex.propose(id, Outcome.NO); // the truth
        // no vm.warp from here: one block
        vm.prank(wallets[0]); ex.dispute(id);
        vm.prank(arbiter); ex.rule(id, Outcome.YES);
        _pay2();
        console2.log("attacker gains (USDC units)", _money(0) - start, "honest wallet left with", _money(1));
    }
    function test2_adminAloneInOneBlock() public {
        _cheap(9);
        uint256 start = _money(0);
        vm.warp(terms.closeTime);
        address p2 = makeAddr("p2");
        vm.startPrank(admin);
        ex.grantRole(ex.PROPOSER_ROLE(), p2);
        ex.grantRole(ex.ARBITER_ROLE(), admin); // even to itself
        vm.stopPrank();
        vm.prank(p2); ex.propose(id, Outcome.NO);
        vm.prank(wallets[0]); ex.dispute(id);
        vm.prank(admin); ex.rule(id, Outcome.YES);
        _pay2();
        console2.log("admin attack gains", _money(0) - start);
        assertTrue(ex.hasRole(ex.ARBITER_ROLE(), admin));
    }
    function test3_silentArbiter() public {
        _cheap(9);
        uint256 start = _money(0);
        vm.warp(terms.closeTime);
        vm.prank(proposer); ex.propose(id, Outcome.NO);
        vm.warp(block.timestamp + terms.disputeWindow - 1);
        vm.prank(wallets[0]); ex.dispute(id);
        vm.warp(terms.cancelTime);
        ex.cancelExpired(id);
        _pay2();
        vm.warp(block.timestamp + 30 days);
        ex.releaseHeldBond(id, true);
        console2.log("loser gains by a silent arbiter", _money(0) - start);
    }
    function test3b_proposerAloneNobodyDisputes() public {
        _cheap(9);
        uint256 start = _money(0);
        _result(Outcome.YES);
        _pay2();
        console2.log("proposer alone, undisputed", _money(0) - start);
    }
    function test3c_rulingAfterCancelTimeStillWorksUntilSomebodyCancels() public {
        _cheap(1);
        vm.warp(terms.closeTime); vm.prank(proposer); ex.propose(id, Outcome.NO);
        vm.prank(wallets[0]); ex.dispute(id);
        vm.warp(terms.cancelTime + 100 days);
        vm.prank(arbiter); ex.rule(id, Outcome.NO);
        console2.log("status", uint8(ex.market(id).status), uint8(ex.market(id).outcome));
    }
    function test5a_operatorInBetween() public {
        // best waiting: 1 sells... give 1 YES tokens first
        _match(_order(3, BUY, NO, 60, 100 * TOKEN), _order(1, BUY, YES, 40, 100 * TOKEN));
        Order memory waiting = _order(1, SELL, YES, 40, 100 * TOKEN);
        Order memory user = _order(2, BUY, YES, 90, 100 * TOKEN);
        uint256 a = _money(0); uint256 u = _money(2);
        _match(_order(0, BUY, YES, 40, 100 * TOKEN), waiting);
        // operator lists the user's NEWER order as the taker of its own sale at 90
        _match(user, _order(0, SELL, YES, 90, 100 * TOKEN));
        console2.log("between: attacker +", _money(0) - a, "user paid", u - _money(2));
    }
    function test5b_whoIsTaker() public {
        Order memory older = _order(1, BUY, NO, 60, 100 * TOKEN);
        Order memory newer = _order(2, BUY, YES, 60, 100 * TOKEN);
        uint256 s = vm.snapshotState();
        uint256 o = _money(1); uint256 n = _money(2);
        _match(newer, older);
        console2.log("right way: older paid", o - _money(1), "newer paid", n - _money(2));
        vm.revertToState(s);
        _match(older, newer);
        console2.log("swapped:   older paid", o - _money(1), "newer paid", n - _money(2));
    }
    function test5c_twoWalletsFillTheRoom() public {
        uint256 b = _money(0) + _money(1);
        // one party with both wallets. The whole contract limit is 1,000.
        for (uint256 i; i < 10; ++i) _match(_order(0, BUY, YES, 50, 100 * TOKEN), _order(1, BUY, NO, 50, 100 * TOKEN));
        console2.log("cost of filling every limit", b - _money(0) - _money(1), "locked", ex.totalLocked());
        _refused(_order(2, BUY, YES, 50, TOKEN), _one(_order(3, BUY, NO, 50, TOKEN)), abi.encodeWithSelector(ProbexExchange.NothingMatched.selector));
        // and out again: 1 sells its NO to 0 at 1 cent, then 0 merges
        for (uint256 i; i < 10; ++i) _match(_order(0, BUY, NO, 1, 100 * TOKEN), _order(1, SELL, NO, 1, 100 * TOKEN));
        vm.prank(wallets[0]); ex.merge(id, uint128(1000 * TOKEN));
        console2.log("total cost in and out", b - _money(0) - _money(1));
    }
    function test6_pauser() public {
        _pairs(100 * TOKEN);
        vm.prank(pauser); ex.lowerLimits(ExchangeAccess.Limits(1, 1, 1));
        _refused(_order(2, BUY, YES, 50, 10_000), _one(_order(0, SELL, YES, 50, 10_000)), _reason(Refusal.TOO_LARGE));
        vm.prank(admin); ex.scheduleLimitRaise(ExchangeAccess.Limits(100e6, 1000e6, 1000e6));
        vm.warp(block.timestamp + 2 days - 1);
        vm.prank(admin); vm.expectRevert(ExchangeAccess.NotReady.selector); ex.applyLimitRaise();
    }
    function test7_feeRounding() public {
        terms.feeBps = 1; id = ex.marketIdOf(terms);
        Order memory taker = _order(1, BUY, NO, 1, 100 * 10_000); taker.maxFeeBps = 1;
        Order[] memory makers = new Order[](100);
        for (uint256 i; i < 100; ++i) makers[i] = _order(0, BUY, YES, 99, 10_000);
        _match(taker, makers);
        console2.log("paid 10,000 units; fee at 1 bps should be 1, is", ex.feesOwed());
    }
    function test9_laterEpoch() public {
        Order memory o = _order(0, BUY, YES, 40, TOKEN); o.epoch = 1;
        _refused(_order(1, BUY, NO, 60, TOKEN), _one(o), abi.encodeWithSelector(ProbexExchange.NothingMatched.selector));
        vm.prank(wallets[0]); ex.cancelAllOrders();
        _match(_order(1, BUY, NO, 60, TOKEN), o);
        console2.log("woke up, filled", ex.filled(ex.hashOrder(o)));
    }
    function test10_wrongToken() public {
        ExchangeAccess.Setup memory s = _setup(); s.usdc = address(new Euro());
        ProbexExchange e = new ProbexExchange(s);
        assertEq(address(e.usdc()), s.usdc);
    }
    function test10b_treasuryAndLimitsAtDeployment() public {
        ExchangeAccess.Setup memory s = _setup();
        s.treasury = operator; s.hardLimits = ExchangeAccess.Limits(type(uint128).max, type(uint128).max, type(uint128).max);
        new ProbexExchange(s);
    }
    function test11_mistakenTransferIsStuck() public {
        vm.prank(wallets[0]); usdc.transfer(AT, 5 * USDC);
        assertEq(usdc.balanceOf(AT), ex.owed() + 5 * USDC);
    }
    function test12_noRolesLeft() public {
        _pairs(100 * TOKEN);
        vm.startPrank(admin);
        ex.revokeRole(ex.OPERATOR_ROLE(), operator); ex.revokeRole(ex.PROPOSER_ROLE(), proposer);
        ex.revokeRole(ex.ARBITER_ROLE(), arbiter); ex.revokeRole(ex.PAUSER_ROLE(), pauser);
        ex.beginDefaultAdminTransfer(address(0));
        vm.warp(block.timestamp + 2 days + 1);
        ex.renounceRole(bytes32(0), admin);
        vm.stopPrank();
        vm.warp(terms.cancelTime); ex.cancelExpired(id); _pay2(); ex.sendFees();
        assertEq(usdc.balanceOf(AT), 0);
    }
    function test13_adminTransferToOperator() public {
        vm.prank(admin); ex.beginDefaultAdminTransfer(operator);
        vm.warp(block.timestamp + 2 days + 1);
        vm.prank(operator); ex.acceptDefaultAdminTransfer();
        assertTrue(ex.hasRole(ex.OPERATOR_ROLE(), operator) && ex.hasRole(bytes32(0), operator));
    }
    function test14_extremeMarkets() public {
        Market memory good = terms;
        uint64 m = type(uint64).max;
        for (uint256 k; k < 6; ++k) {
            terms = good;
            if (k == 0) (terms.tradingEnds, terms.closeTime, terms.cancelTime) = (m, m, m);
            if (k == 1) terms.cancelTime = m;
            if (k == 2) terms.disputeWindow = m;
            if (k == 3) terms.bond = type(uint128).max;
            if (k == 4) terms.feeBps = type(uint16).max;
            if (k == 5) terms.closeTime = m;
            id = ex.marketIdOf(terms);
            Order memory t = _order(1, BUY, NO, 60, TOKEN); t.maxFeeBps = type(uint16).max;
            _refused(t, _one(_order(0, BUY, YES, 40, TOKEN)), abi.encodeWithSelector(ProbexExchange.InvalidMarket.selector));
        }
    }
}
