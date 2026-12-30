// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {ExchangeSettlement} from "../../src/contracts/exchange/ExchangeSettlement.sol";
import {Market, Order, Outcome, Status} from "../../src/contracts/exchange/ExchangeTypes.sol";
import {ProbexExchange} from "../../src/contracts/exchange/ProbexExchange.sol";
import {ExchangeBase} from "./ExchangeBase.t.sol";

/// Anything, in any order, on two markets: matches of every kind with several waiting orders, wallets that are blocked or
/// withdraw their approval, merges, results, disputes, rulings, cancels, payouts in parts, time passing. After every step
/// the contract holds exactly what it owes, and at the end everybody gets out all of it.
abstract contract ExchangeRandom is ExchangeBase {
    enum Did {
        PAIR,
        MOVE,
        END_PAIR,
        SKIP,
        MERGE,
        CANCEL,
        PROPOSE,
        DISPUTE,
        RULE,
        FINALIZE,
        EXPIRE,
        PAY,
        HELD,
        SEND,
        FEES,
        BOND
    }

    Market[2] internal both;
    bytes32[2] internal ids;
    Order[] internal placed;
    uint256[16] public did;
    uint256 internal seed;
    uint256 internal supply;

    function setUp() public virtual override {
        super.setUp();
        both[0] = terms;
        both[1] = _terms("second market");
        both[1].tradingEnds += 2 days;
        both[1].closeTime += 2 days;
        both[1].cancelTime += 3 days;
        (ids[0], ids[1]) = (id, ex.marketIdOf(both[1]));
        supply = usdc.totalSupply();
    }

    function _next(uint256 n) internal returns (uint256) {
        seed = uint256(keccak256(abi.encode(seed)));
        return seed % n;
    }

    function step(uint256 random) public {
        seed = random;
        _use(_next(2));
        uint256 what = _next(100);
        if (what < 50) _trade();
        else if (what < 54) _merge();
        else if (what < 57) _cancel();
        else if (what < 62) _toggle();
        else if (what < 66) vm.warp(block.timestamp + _next(what == 65 ? 30 hours : 20 minutes));
        else if (what < 82) _settle();
        else if (what < 92) _payout();
        else if (what < 95) _send();
        else if (what < 97) _fees();
        else _bond();
        check();
    }

    function _use(uint256 m) internal {
        terms = both[m];
        id = ids[m];
    }

    function _trade() internal {
        uint256 by = _next(4);
        bool yes = _next(2) == 0;
        bool buy = _next(5) > 1;
        Order memory taker = _order(by, buy, yes, uint8(30 + _next(41)), (1 + _next(3_000)) * 10_000);
        taker.expiry = type(uint64).max;
        uint256 n = 1 + _next(4);
        Order[] memory makers = new Order[](n);
        for (uint256 i; i < n; ++i) {
            if (placed.length > 0 && _next(3) == 0) {
                makers[i] = placed[_next(placed.length)];
                continue;
            }
            // Mostly orders that meet the new one, so that a lot really happens.
            bool pair = _next(2) == 0;
            uint256 most = pair ? 100 - taker.priceCents : taker.priceCents;
            bool up = pair ? buy : !buy;
            uint8 price = uint8(up ? most + _next(8) : most - _next(8));
            makers[i] = _order(_next(4), pair ? buy : !buy, pair ? !yes : yes, price, (1 + _next(2_000)) * 10_000);
            makers[i].expiry = _next(10) == 0 ? uint64(block.timestamp) : type(uint64).max;
            makers[i].epoch = _next(10) == 0 ? 0 : ex.epochOf(makers[i].wallet);
            placed.push(makers[i]);
        }
        taker.epoch = ex.epochOf(taker.wallet);
        placed.push(taker);
        _try(taker, makers);
    }

    function _try(Order memory taker, Order[] memory makers) internal {
        uint256[] memory before = new uint256[](makers.length);
        for (uint256 i; i < makers.length; ++i) before[i] = ex.filled(ex.hashOrder(makers[i]));
        uint256[4] memory worth = [_worth(0), _worth(1), _worth(2), _worth(3)];
        uint256 fees = ex.feesOwed();
        bytes memory sig = _sign(taker);
        bytes[] memory sigs = _signAll(makers);
        vm.prank(operator);
        try ex.matchOrders(terms, taker, sig, makers, sigs) {
            uint256 sum;
            for (uint256 i; i < makers.length; ++i) {
                bytes32 h = ex.hashOrder(makers[i]);
                uint256 now_ = ex.filled(h);
                if (now_ == before[i]) {
                    ++did[uint256(Did.SKIP)];
                    continue;
                }
                assertLe(now_, makers[i].amount, "filled beyond the order");
                sum += now_ - before[i];
                // The same order twice in the list counts once.
                for (uint256 j; j < i; ++j) {
                    if (ex.hashOrder(makers[j]) != h) continue;
                    sum -= now_ - before[i];
                    break;
                }
                ++did[uint256(makers[i].yes == taker.yes ? Did.MOVE : taker.buy ? Did.PAIR : Did.END_PAIR)];
            }
            assertEq(ex.filled(ex.hashOrder(taker)), sum, "both sides of a match are equal");
            assertLe(sum, taker.amount);
            // USDC only moves between the four wallets, the locked pairs and the fees.
            uint256 total;
            uint256 old;
            for (uint256 i; i < 4; ++i) (total, old) = (total + _worth(i), old + worth[i]);
            assertEq(total + ex.feesOwed(), old + fees, "value is neither made nor lost");
        } catch {}
    }

    /// USDC in the wallet, owed to it, and its tokens at 0.50 each in both markets that are not final.
    function _worth(uint256 who) internal view returns (uint256 w) {
        w = _money(who) + ex.unpaid(wallets[who]);
        for (uint256 m; m < 2; ++m) {
            (uint256 yes, uint256 no) = ex.positions(ids[m], wallets[who]);
            Outcome o = ex.market(ids[m]).status == Status.FINAL ? ex.market(ids[m]).outcome : Outcome.CANCELLED;
            w += o == Outcome.YES ? yes : o == Outcome.NO ? no : (yes + no) / 2;
        }
    }

    function _merge() internal {
        uint256 who = _next(4);
        (uint256 yes, uint256 no) = _held(who);
        uint256 most = (yes < no ? yes : no) / 10_000;
        if (most == 0) return;
        vm.prank(wallets[who]);
        try ex.merge(id, uint128((1 + _next(most)) * 10_000)) {
            ++did[uint256(Did.MERGE)];
        } catch {}
    }

    function _cancel() internal {
        if (_next(4) == 0) {
            vm.prank(wallets[_next(4)]);
            ex.cancelAllOrders();
        } else if (placed.length > 0) {
            Order memory o = placed[_next(placed.length)];
            vm.prank(o.wallet);
            ex.cancelOrder(o);
        }
        ++did[uint256(Did.CANCEL)];
    }

    function _toggle() internal {
        address who = _next(6) == 0 ? treasury : wallets[_next(4)];
        if (_next(2) == 0) {
            usdc.setBlocked(who, _next(3) == 0);
        } else {
            vm.prank(who);
            usdc.approve(AT, _next(3) == 0 ? _next(5e6) : type(uint256).max);
        }
    }

    function _settle() internal {
        ExchangeSettlement.MarketState memory m = ex.market(id);
        if (m.status == Status.OPEN) {
            if (block.timestamp < m.closeTime) {
                if (_next(8) != 0) return;
                vm.warp(m.closeTime);
            }
            if (_next(4) == 0) vm.warp(m.cancelTime > block.timestamp ? m.cancelTime : block.timestamp);
            vm.prank(proposer);
            try ex.propose(id, Outcome(1 + _next(3))) {
                ++did[uint256(Did.PROPOSE)];
            } catch {
                try ex.cancelExpired(id) {
                    ++did[uint256(Did.EXPIRE)];
                } catch {}
            }
        } else if (m.status == Status.PROPOSED) {
            if (_next(3) > 0) {
                vm.prank(wallets[_next(4)]);
                try ex.dispute(id) {
                    ++did[uint256(Did.DISPUTE)];
                } catch {}
            } else {
                if (_next(2) == 0) vm.warp(uint256(m.proposedAt) + m.disputeWindow);
                try ex.finalize(id) {
                    ++did[uint256(Did.FINALIZE)];
                } catch {}
            }
        } else if (m.status == Status.DISPUTED) {
            if (_next(2) == 0) {
                uint256 from = uint256(m.proposedAt) + m.disputeWindow;
                if (block.timestamp < from) {
                    vm.prank(arbiter);
                    vm.expectRevert(ExchangeSettlement.TooEarly.selector);
                    ex.rule(id, Outcome.NO);
                    vm.warp(from);
                }
                vm.prank(arbiter);
                ex.rule(id, Outcome(1 + _next(3)));
                ++did[uint256(Did.RULE)];
            } else {
                if (block.timestamp < m.cancelTime) vm.warp(m.cancelTime);
                ex.cancelExpired(id);
                ++did[uint256(Did.EXPIRE)];
            }
        }
    }

    function _payout() internal {
        if (ex.market(id).status != Status.FINAL) return;
        address[] memory some = new address[](1 + _next(3));
        for (uint256 i; i < some.length; ++i) some[i] = wallets[_next(4)];
        uint256[4] memory worth = [_worth(0), _worth(1), _worth(2), _worth(3)];
        uint256 held = ex.totalUnpaid();
        ex.payOut(id, some);
        ++did[uint256(Did.PAY)];
        if (ex.totalUnpaid() > held) ++did[uint256(Did.HELD)];
        for (uint256 i; i < 4; ++i) assertEq(_worth(i), worth[i], "a payout changes nobody's total");
    }

    function _send() internal {
        uint256 who = _next(4);
        for (uint256 i; i < 3 && ex.unpaid(wallets[who]) == 0; ++i) who = (who + 1) % 4;
        if (_next(2) == 0) usdc.setBlocked(wallets[who], false);
        try ex.sendUnpaid(wallets[who]) {
            ++did[uint256(Did.SEND)];
        } catch {}
    }

    function _fees() internal {
        try ex.sendFees() {
            ++did[uint256(Did.FEES)];
        } catch {}
    }

    function _bond() internal {
        vm.prank(arbiter);
        try ex.releaseHeldBond(id, _next(2) == 0) {
            ++did[uint256(Did.BOND)];
        } catch {}
    }

    function check() public view {
        _exact();
        assertEq(usdc.totalSupply(), supply);
        uint256 locked;
        for (uint256 m; m < 2; ++m) {
            ExchangeSettlement.MarketState memory s = ex.market(ids[m]);
            (uint256 yes, uint256 no) = (0, 0);
            for (uint256 i; i < 4; ++i) {
                (uint256 y, uint256 n) = ex.positions(ids[m], wallets[i]);
                (yes, no) = (yes + y, no + n);
            }
            if (s.status != Status.FINAL) {
                assertEq(yes, s.locked, "every YES is backed by 1 USDC");
                assertEq(no, s.locked, "every NO is backed by 1 USDC");
            } else {
                uint256 due = s.outcome == Outcome.YES ? yes : s.outcome == Outcome.NO ? no : (yes + no) / 2;
                assertEq(due, s.locked, "what is left pays every winner");
            }
            locked += s.locked;
        }
        assertEq(ex.totalLocked(), locked);
        assertLe(locked, 1_000e6, "limit");
    }

    /// Settles what is open, unblocks everybody and pays: nothing may be left behind.
    function everybodyOut() public {
        for (uint256 i; i < 4; ++i) usdc.setBlocked(wallets[i], false);
        usdc.setBlocked(treasury, false);
        for (uint256 m; m < 2; ++m) {
            _use(m);
            Status s = ex.market(id).status;
            if (s == Status.NONE) continue;
            if (s == Status.PROPOSED) {
                vm.warp(block.timestamp + 30 days);
                ex.finalize(id);
            } else if (s != Status.FINAL) {
                if (block.timestamp < terms.cancelTime) vm.warp(terms.cancelTime);
                ex.cancelExpired(id);
            }
            _payAll();
            if (ex.market(id).bondHeldAt != 0) {
                vm.prank(arbiter);
                ex.releaseHeldBond(id, true);
            }
        }
        for (uint256 i; i < 4; ++i) if (ex.unpaid(wallets[i]) != 0) ex.sendUnpaid(wallets[i]);
        if (ex.feesOwed() != 0) ex.sendFees();
        assertEq(ex.owed(), 0);
        assertEq(usdc.balanceOf(AT), 0, "nothing is stuck");
    }
}

/// Fixed streams, long enough that every kind of step really happened many times.
contract ExchangeStreamsTest is ExchangeRandom {
    function testRandomStreamsReachEverythingAndLeaveNothingBehind() public {
        vm.pauseGasMetering();
        uint256[16] memory sum;
        for (uint256 run; run < 80; ++run) {
            uint256 s = vm.snapshotState();
            for (uint256 i; i < 150; ++i) this.step(uint256(keccak256(abi.encode(run, i))));
            this.everybodyOut();
            for (uint256 i; i < 16; ++i) sum[i] += did[i];
            vm.revertToState(s);
        }
        for (uint256 i; i < 16; ++i) {
            emit log_named_uint(vm.toString(i), sum[i]);
            assertGt(sum[i], 5, vm.toString(i));
        }
    }
}

/// The same steps, chosen by Foundry, which also shrinks a failure to its shortest form.
contract ExchangeInvariantTest is ExchangeRandom {
    function setUp() public override {
        super.setUp();
        bytes4[] memory only = new bytes4[](1);
        only[0] = this.step.selector;
        targetSelector(FuzzSelector(address(this), only));
        targetContract(address(this));
    }

    /// forge-config: default.invariant.runs = 40
    /// forge-config: default.invariant.depth = 120
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_holdsExactlyWhatItOwes() public view {
        check();
    }

    function afterInvariant() public {
        everybodyOut();
    }
}
