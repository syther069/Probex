// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Vm} from "forge-std/Vm.sol";
import {ExchangeAccess} from "../../src/contracts/exchange/ExchangeAccess.sol";
import {ExchangeSettlement} from "../../src/contracts/exchange/ExchangeSettlement.sol";
import {Market, Order, Outcome, Status} from "../../src/contracts/exchange/ExchangeTypes.sol";
import {ProbexExchange} from "../../src/contracts/exchange/ProbexExchange.sol";
import {ExchangeBase} from "./ExchangeBase.t.sol";

/// A second bookkeeping, made from the events alone, as the server does it. After every step it must agree with the
/// contract and with the USDC in every wallet. Four fees, every price from 1 to 99, USDC sent by mistake, limits that move,
/// and times when USDC refuses the exchange itself. EXCHANGE_LEDGER_RUNS makes it longer.
contract ExchangeLedgerTest is ExchangeBase {
    uint256 internal constant MARKETS = 4;

    struct Book {
        uint256 yes;
        uint256 no;
    }

    enum Did {
        MATCH,
        MERGE,
        DONATE,
        LIMITS,
        RULE,
        HELD,
        SENT,
        CANCEL
    }

    Market[MARKETS] internal all;
    bytes32[MARKETS] internal ids;
    mapping(bytes32 => mapping(address => Book)) internal books;
    mapping(address => int256) internal cash; // what a wallet got from the exchange, less what it paid
    mapping(address => uint256) internal heldBack;
    uint256 internal donated;
    uint256 internal seed;
    uint256[8] internal did;

    function setUp() public override {
        super.setUp();
        uint16[MARKETS] memory fees = [uint16(0), 33, 100, 200];
        for (uint256 i; i < MARKETS; ++i) {
            all[i] = _terms(vm.toString(i));
            all[i].feeBps = fees[i];
            ids[i] = ex.marketIdOf(all[i]);
        }
    }

    function _next(uint256 n) internal returns (uint256) {
        seed = uint256(keccak256(abi.encode(seed)));
        return seed % n;
    }

    function testTheEventsTellEverythingAndEveryUnitIsAccountedFor() public {
        vm.pauseGasMetering();
        uint256 runs = vm.envOr("EXCHANGE_LEDGER_RUNS", uint256(25));
        uint256 from = vm.envOr("EXCHANGE_LEDGER_FROM", uint256(0));
        uint256[8] memory sum;
        for (uint256 run = from; run < from + runs; ++run) {
            uint256 s = vm.snapshotState();
            this.stream(run);
            for (uint256 i; i < 8; ++i) sum[i] += did[i];
            vm.revertToState(s);
        }
        for (uint256 i; i < 8; ++i) {
            emit log_named_uint(vm.toString(i), sum[i]);
            assertGt(sum[i], 3, vm.toString(i));
        }
    }

    function stream(uint256 run) external {
        seed = uint256(keccak256(abi.encode("ledger", run)));
        for (uint256 i; i < 100; ++i) {
            _use(_next(MARKETS));
            uint256 what = _next(100);
            if (what < 70) _trade();
            else if (what < 80) _merge();
            else if (what < 86) _donate();
            else if (what < 93) _limits();
            else usdc.setBlocked(wallets[_next(4)], _next(3) == 0);
            _check();
        }
        for (uint256 m; m < MARKETS; ++m) {
            _use(m);
            if (ex.market(id).status == Status.OPEN) _settle();
        }
        for (uint256 m; m < MARKETS; ++m) {
            _use(m);
            if (ex.market(id).status != Status.FINAL) continue;
            usdc.setBlocked(AT, _next(3) == 0);
            vm.recordLogs();
            _payAll();
            _read();
            usdc.setBlocked(AT, false);
            _check();
        }
        for (uint256 i; i < 4; ++i) {
            usdc.setBlocked(wallets[i], false);
            if (ex.unpaid(wallets[i]) == 0) continue;
            vm.recordLogs();
            ex.sendUnpaid(wallets[i]);
            _read();
            _check();
        }
        if (ex.feesOwed() != 0) ex.sendFees();
        assertEq(ex.owed(), 0, "everybody is out");
        assertEq(usdc.balanceOf(AT), donated, "only the USDC sent by mistake is left");
    }

    function _use(uint256 m) internal {
        (terms, id) = (all[m], ids[m]);
    }

    function _trade() internal {
        bool buy = _next(5) > 1;
        bool yes = _next(2) == 0;
        Order memory taker = _order(_next(4), buy, yes, uint8(1 + _next(99)), (1 + _next(4_000)) * 10_000);
        taker.maxFeeBps = terms.feeBps;
        Order[] memory makers = new Order[](1 + _next(4));
        for (uint256 i; i < makers.length; ++i) {
            bool pair = _next(2) == 0;
            // At least good enough for the newer order, anywhere up to the end of the scale.
            uint256 edge = pair ? 100 - taker.priceCents : taker.priceCents;
            bool up = pair ? buy : !buy;
            uint256 price = up ? edge + _next(100 - edge) : 1 + _next(edge);
            makers[i] = _order(_next(4), pair ? buy : !buy, pair ? !yes : yes, uint8(price), (1 + _next(2_000)) * 10_000);
            makers[i].maxFeeBps = 0; // a waiting order pays no fee, whatever it signed
        }
        bytes memory sig = _sign(taker);
        bytes[] memory sigs = _signAll(makers);
        vm.recordLogs();
        vm.prank(operator);
        try ex.matchOrders(terms, taker, sig, makers, sigs) {
            _read();
            ++did[uint256(Did.MATCH)];
        } catch {
            vm.getRecordedLogs(); // Foundry also records what was undone
        }
    }

    function _merge() internal {
        uint256 who = _next(4);
        (uint256 yes, uint256 no) = _held(who);
        uint256 most = (yes < no ? yes : no) / 10_000;
        if (most == 0 || usdc.blocked(wallets[who])) return;
        uint128 amount = uint128((1 + _next(most)) * 10_000);
        vm.recordLogs();
        vm.prank(wallets[who]);
        ex.merge(id, amount);
        _read();
        ++did[uint256(Did.MERGE)];
    }

    function _donate() internal {
        uint256 who = _next(4);
        uint256 amount = 1 + _next(50_000);
        if (usdc.blocked(wallets[who]) || _money(who) < amount) return;
        vm.prank(wallets[who]);
        usdc.transfer(AT, amount);
        cash[wallets[who]] -= int256(amount);
        donated += amount;
        ++did[uint256(Did.DONATE)];
    }

    function _limits() internal {
        if (_next(2) == 0) {
            (uint128 order,,) = ex.limits();
            uint128 to = uint128(1 + _next(order));
            vm.prank(pauser);
            ex.lowerLimits(ExchangeAccess.Limits(to, to, to));
        } else {
            uint256 t = vm.getBlockTimestamp();
            vm.startPrank(admin);
            ex.scheduleLimitRaise(ExchangeAccess.Limits(500e6, 2_000e6, 4_000e6));
            vm.warp(t + 2 days);
            ex.applyLimitRaise();
            vm.stopPrank();
            vm.warp(t);
        }
        ++did[uint256(Did.LIMITS)];
    }

    /// A result without a dispute, one with a ruling, or none at all.
    function _settle() internal {
        uint256 how = _next(3);
        if (how == 0) {
            vm.warp(terms.cancelTime);
            ex.cancelExpired(id);
            ++did[uint256(Did.CANCEL)];
        } else {
            vm.warp(terms.closeTime);
            vm.prank(proposer);
            ex.propose(id, Outcome(1 + _next(3)));
            uint256 who = _next(4);
            if (how == 1 && !usdc.blocked(wallets[who]) && _money(who) >= terms.bond) {
                vm.recordLogs();
                vm.prank(wallets[who]);
                ex.dispute(id);
                vm.warp(terms.closeTime + terms.disputeWindow);
                vm.prank(arbiter);
                ex.rule(id, Outcome(1 + _next(3)));
                _read();
                ++did[uint256(Did.RULE)];
            } else {
                vm.warp(terms.closeTime + terms.disputeWindow);
                ex.finalize(id);
            }
        }
        _check();
    }

    /// Writes the events into the second bookkeeping.
    function _read() internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != AT) continue;
            bytes32 kind = logs[i].topics[0];
            if (kind == ProbexExchange.Matched.selector) {
                _readMatch(logs[i]);
            } else if (kind == ProbexExchange.Merged.selector) {
                address who = _wallet(logs[i].topics[2]);
                uint256 amount = abi.decode(logs[i].data, (uint256));
                Book storage b = books[logs[i].topics[1]][who];
                b.yes -= amount;
                b.no -= amount;
                cash[who] += int256(amount);
            } else if (kind == ExchangeSettlement.PaidOut.selector) {
                address who = _wallet(logs[i].topics[2]);
                (uint256 yes, uint256 no, uint256 paid) = abi.decode(logs[i].data, (uint256, uint256, uint256));
                assertEq(books[logs[i].topics[1]][who].yes, yes, "YES paid out");
                assertEq(books[logs[i].topics[1]][who].no, no, "NO paid out");
                delete books[logs[i].topics[1]][who];
                cash[who] += int256(paid);
            } else if (kind == ExchangeSettlement.PaymentHeld.selector) {
                address who = _wallet(logs[i].topics[1]);
                uint256 amount = abi.decode(logs[i].data, (uint256));
                heldBack[who] += amount;
                cash[who] -= int256(amount);
                ++did[uint256(Did.HELD)];
            } else if (kind == ExchangeSettlement.UnpaidSent.selector) {
                address who = _wallet(logs[i].topics[1]);
                uint256 amount = abi.decode(logs[i].data, (uint256));
                heldBack[who] -= amount;
                cash[who] += int256(amount);
                ++did[uint256(Did.SENT)];
            } else if (kind == ExchangeSettlement.OutcomeDisputed.selector) {
                cash[_wallet(logs[i].topics[2])] -= int256(abi.decode(logs[i].data, (uint256)));
            } else if (kind == ExchangeSettlement.BondReturned.selector) {
                cash[_wallet(logs[i].topics[2])] += int256(abi.decode(logs[i].data, (uint256)));
            }
        }
    }

    function _readMatch(Vm.Log memory l) internal {
        (,, bool makerBuys, bool makerYes, bool takerBuys, bool takerYes, uint8 cents, uint256 amount, uint256 fee) =
            abi.decode(l.data, (bytes32, bytes32, bool, bool, bool, bool, uint8, uint256, uint256));
        _side(l.topics[1], _wallet(l.topics[2]), makerBuys, makerYes, amount, amount * cents / 100, 0);
        uint256 paid = amount * (makerYes == takerYes ? cents : 100 - cents) / 100;
        // The fee rounds up by less than one unit, and at 0%, 1% and 2% it is exact.
        assertGe(fee * 10_000, paid * terms.feeBps, "fee too low");
        assertLt(fee * 10_000, paid * terms.feeBps + 10_000, "fee too high");
        if (terms.feeBps % 100 == 0) assertEq(fee * 10_000, paid * terms.feeBps, "whole percents are exact");
        _side(l.topics[1], _wallet(l.topics[3]), takerBuys, takerYes, amount, paid, fee);
    }

    function _side(bytes32 m, address who, bool buys, bool yes, uint256 amount, uint256 paid, uint256 fee) internal {
        Book storage b = books[m][who];
        if (buys) {
            if (yes) b.yes += amount;
            else b.no += amount;
            cash[who] -= int256(paid + fee);
        } else {
            if (yes) b.yes -= amount;
            else b.no -= amount;
            cash[who] += int256(paid - fee);
        }
    }

    function _wallet(bytes32 topic) internal pure returns (address) {
        return address(uint160(uint256(topic)));
    }

    function _check() internal view {
        assertEq(usdc.balanceOf(AT), ex.owed() + donated, "held is what is owed and what was sent by mistake");
        uint256 locked;
        for (uint256 m; m < MARKETS; ++m) {
            uint256 yes;
            uint256 no;
            for (uint256 i; i < 4; ++i) {
                (uint256 y, uint256 n) = ex.positions(ids[m], wallets[i]);
                Book storage b = books[ids[m]][wallets[i]];
                assertEq(y, b.yes, "YES of a wallet");
                assertEq(n, b.no, "NO of a wallet");
                assertTrue(y % 10_000 == 0 && n % 10_000 == 0, "whole steps");
                (yes, no) = (yes + y, no + n);
            }
            ExchangeSettlement.MarketState memory s = ex.market(ids[m]);
            if (s.status != Status.FINAL) {
                assertEq(yes, s.locked, "YES against locked USDC");
                assertEq(no, s.locked, "NO against locked USDC");
            }
            locked += s.locked;
        }
        assertEq(locked, ex.totalLocked(), "all markets");
        for (uint256 i; i < 4; ++i) {
            assertEq(int256(_money(i)), int256(1_000 * USDC) + cash[wallets[i]], "USDC of a wallet");
            assertEq(ex.unpaid(wallets[i]), heldBack[wallets[i]], "held back");
        }
    }
}
