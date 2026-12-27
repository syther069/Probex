// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ExchangeAccess} from "../../src/contracts/exchange/ExchangeAccess.sol";
import {ExchangeSettlement} from "../../src/contracts/exchange/ExchangeSettlement.sol";
import {Market, Order, Outcome, Refusal, Status} from "../../src/contracts/exchange/ExchangeTypes.sol";
import {ProbexExchange} from "../../src/contracts/exchange/ProbexExchange.sol";
import {ExchangeBase, TestUsdc} from "./ExchangeBase.t.sol";

/// A smart wallet with one owner, and ways to misbehave.
contract SmartWallet {
    enum Mode {
        HONEST,
        SHORT_ANSWER,
        BURNS_GAS,
        HUGE_ANSWER,
        REVERTS
    }

    address public immutable owner;
    Mode public mode;

    constructor(address owner_, TestUsdc usdc, address spender) {
        owner = owner_;
        usdc.approve(spender, type(uint256).max);
    }

    function setMode(Mode m) external {
        mode = m;
    }

    function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        if (mode == Mode.BURNS_GAS) while (true) {}
        if (mode == Mode.REVERTS) revert("no");
        if (mode == Mode.SHORT_ANSWER) assembly { mstore(0, shl(224, 0x1626ba7e)) return(0, 4) }
        if (mode == Mode.HUGE_ANSWER) assembly { return(0, 200000) }
        (address signer,,) = ECDSA.tryRecover(hash, sig);
        return signer == owner ? IERC1271.isValidSignature.selector : bytes4(0);
    }
}

contract ExchangeMatchingTest is ExchangeBase {
    function _skips(Order memory bad, Refusal why) internal {
        // A good order after the bad one still matches: the bad one is only skipped.
        Order memory good = _order(2, BUY, YES, 50, 2 * TOKEN);
        Order memory taker = _order(1, BUY, NO, 60, 2 * TOKEN);
        bytes memory sig = _sign(taker);
        bytes[] memory sigs = _signAll(_two(bad, good));
        _skipsWith(taker, sig, bad, good, sigs, why);
    }

    function _skipsWith(Order memory taker, bytes memory sig, Order memory bad, Order memory good, bytes[] memory sigs, Refusal why)
        internal
    {
        uint256 before = ex.filled(ex.hashOrder(bad));
        vm.expectEmit(address(ex));
        emit ProbexExchange.OrderSkipped(ex.hashOrder(bad), why);
        vm.prank(operator);
        ex.matchOrders(terms, taker, sig, _two(bad, good), sigs);
        assertEq(ex.filled(ex.hashOrder(bad)), before);
        assertEq(ex.filled(ex.hashOrder(good)), 2 * TOKEN);
        _exact();
    }

    // ---------------------------------------------------------------- the market record

    function testAMarketIsRecordedAtItsFirstMatchAndNotBefore() public {
        assertEq(uint256(ex.market(id).status), uint256(Status.NONE));
        _pairs(TOKEN);
        assertEq(uint256(ex.market(id).status), uint256(Status.OPEN));
        assertEq(ex.market(id).bond, terms.bond);
        assertEq(ex.market(id).closeTime, terms.closeTime);
    }

    function testRefusesTermsOutsideTheRules() public {
        Market memory good = terms;
        for (uint256 i; i < 11; ++i) {
            terms = good;
            if (i == 0) terms.termsHash = 0;
            if (i == 1) terms.tradingEnds = terms.closeTime + 1;
            if (i == 2) terms.disputeWindow = 24 hours - 1;
            if (i == 3) terms.disputeWindow = 7 days + 1;
            if (i == 4) terms.bond = 25e6 - 1;
            if (i == 5) terms.bond = 500e6 + 1;
            if (i == 6) terms.feeBps = 201;
            if (i == 7) terms.cancelTime = terms.closeTime + 30 days + 1;
            if (i == 8) terms.cancelTime = terms.closeTime + 24 hours + 24 hours + 48 hours - 1;
            if (i == 9) terms.closeTime = uint64(block.timestamp + 366 days + 1);
            if (i == 10) (terms.closeTime, terms.cancelTime) = (type(uint64).max, type(uint64).max);
            id = ex.marketIdOf(terms);
            Order memory taker = _order(1, BUY, NO, 60, TOKEN);
            taker.maxFeeBps = 500;
            _refused(taker, _one(_order(0, BUY, YES, 40, TOKEN)), abi.encodeWithSelector(ProbexExchange.InvalidMarket.selector));
        }
    }

    function testOtherTermsAreAnotherMarketSoSignedOrdersDoNotFit() public {
        Order memory taker = _order(1, BUY, NO, 60, TOKEN);
        Order memory maker = _order(0, BUY, YES, 40, TOKEN);
        terms.feeBps = 40;
        _refused(taker, _one(maker), _reason(Refusal.WRONG_MARKET));
    }

    function testStopsExactlyWhenTradingEnds() public {
        Order memory taker = _order(1, BUY, NO, 60, TOKEN);
        Order memory maker = _order(0, BUY, YES, 40, TOKEN);
        (taker.expiry, maker.expiry) = (type(uint64).max, type(uint64).max);
        vm.warp(terms.tradingEnds);
        _refused(taker, _one(maker), abi.encodeWithSelector(ExchangeSettlement.TooLate.selector));
        vm.warp(terms.tradingEnds - 1);
        _match(taker, maker);
        _exact();
    }

    // ---------------------------------------------------------------- orders

    function testOneNewOrderMeetsSeveralWaitingOnesAndTheRestStaysOpen() public {
        Order memory a = _order(0, BUY, YES, 45, 3 * TOKEN);
        Order memory b = _order(2, BUY, YES, 42, 10 * TOKEN);
        Order memory taker = _order(1, BUY, NO, 60, 5 * TOKEN);
        _match(taker, _two(a, b));
        assertEq(ex.filled(ex.hashOrder(a)), 3 * TOKEN);
        assertEq(ex.filled(ex.hashOrder(b)), 2 * TOKEN);
        // The rest of the second order fills later, with the same signature.
        _match(_order(3, BUY, NO, 58, 100 * TOKEN), b);
        assertEq(ex.filled(ex.hashOrder(b)), 10 * TOKEN);
        assertEq(ex.totalLocked(), 13 * TOKEN);
        _exact();
    }

    function testNeverFillsAnOrderTwice() public {
        Order memory maker = _order(0, BUY, YES, 40, TOKEN);
        Order memory taker = _order(1, BUY, NO, 60, TOKEN);
        _match(taker, maker);
        _refused(taker, _one(_order(2, BUY, YES, 40, TOKEN)), _reason(Refusal.FILLED));
        _skips(maker, Refusal.FILLED);
        // Also not when it stands twice in one list.
        Order memory again = _order(0, BUY, YES, 40, TOKEN);
        _match(_order(3, BUY, NO, 60, 5 * TOKEN), _two(again, again));
        assertEq(ex.filled(ex.hashOrder(again)), TOKEN);
        _exact();
    }

    function testSkipsEveryKindOfWaitingOrderThatCannotBeFilled() public {
        uint256 s = vm.snapshotState();
        Order memory o = _order(0, BUY, YES, 39, 2 * TOKEN);
        _skips(o, Refusal.NO_CROSS);
        vm.revertToState(s);
        _skips(_order(0, SELL, YES, 40, 2 * TOKEN), Refusal.NO_CROSS);
        vm.revertToState(s);
        _skips(_order(1, BUY, YES, 40, 2 * TOKEN), Refusal.SAME_WALLET);
        vm.revertToState(s);
        o = _order(0, BUY, YES, 40, 2 * TOKEN);
        o.expiry = uint64(block.timestamp);
        _skips(o, Refusal.EXPIRED);
        vm.revertToState(s);
        o.expiry = uint64(block.timestamp + 1);
        o.marketId = keccak256("another");
        _skips(o, Refusal.WRONG_MARKET);
        vm.revertToState(s);
        o.marketId = id;
        o.priceCents = 100;
        _skips(o, Refusal.BAD_PRICE);
        vm.revertToState(s);
        o.priceCents = 0;
        _skips(o, Refusal.BAD_PRICE);
        vm.revertToState(s);
        o.priceCents = 40;
        o.amount = 2e6 + 1;
        _skips(o, Refusal.BAD_AMOUNT);
        vm.revertToState(s);
        o.amount = 0;
        _skips(o, Refusal.BAD_AMOUNT);
        vm.revertToState(s);
        o.amount = uint128(250 * TOKEN + 10_000);
        _skips(o, Refusal.TOO_LARGE);
        vm.revertToState(s);
        o.amount = uint128(2 * TOKEN);
        o.epoch = 1;
        _skips(o, Refusal.CANCELLED);
        vm.revertToState(s);
        _skips(_order(0, SELL, NO, 40, 2 * TOKEN), Refusal.NO_TOKENS);
    }

    function testAWaitingWalletThatCannotPayIsSkipped() public {
        uint256 s = vm.snapshotState();
        vm.prank(wallets[0]);
        usdc.approve(AT, 0);
        _skips(_order(0, BUY, YES, 40, 2 * TOKEN), Refusal.NO_USDC);
        vm.revertToState(s);
        vm.prank(wallets[0]);
        usdc.transfer(address(1), 1_000 * USDC);
        _skips(_order(0, BUY, YES, 40, 2 * TOKEN), Refusal.NO_USDC);
        vm.revertToState(s);
        usdc.setBlocked(wallets[0], true);
        _skips(_order(0, BUY, YES, 40, 2 * TOKEN), Refusal.NO_USDC);
    }

    function testTheNewerOrderHasToPayOrNothingHappens() public {
        Order memory taker = _order(1, BUY, NO, 60, TOKEN);
        Order[] memory makers = _one(_order(0, BUY, YES, 40, TOKEN));
        bytes memory sig = _sign(taker);
        bytes[] memory sigs = _signAll(makers);
        vm.prank(wallets[1]);
        usdc.approve(AT, 602_999); // the price and the fee are 603,000
        vm.expectRevert();
        vm.prank(operator);
        ex.matchOrders(terms, taker, sig, makers, sigs);
        assertEq(_money(0), 1_000 * USDC);
        vm.prank(wallets[1]);
        usdc.approve(AT, 603_000);
        _match(taker, makers);
        _exact();
        // Selling what it does not have.
        _refused(_order(2, SELL, YES, 40, TOKEN), _one(_order(3, BUY, YES, 40, TOKEN)), _reason(Refusal.NO_TOKENS));
    }

    function testNothingMatchedRevertsSoItNeverCostsAFee() public {
        _refused(
            _order(1, BUY, NO, 60, TOKEN), _one(_order(0, BUY, YES, 39, TOKEN)),
            abi.encodeWithSelector(ProbexExchange.NothingMatched.selector)
        );
        Order[] memory none = new Order[](0);
        _refused(_order(1, BUY, NO, 60, TOKEN), none, abi.encodeWithSelector(ProbexExchange.InvalidBatch.selector));
    }

    function testTheSignedFeeIsTheMost() public {
        Order memory taker = _order(1, BUY, NO, 60, TOKEN);
        taker.maxFeeBps = 49;
        Order memory maker = _order(0, BUY, YES, 40, TOKEN);
        maker.maxFeeBps = 0; // a waiting order pays no fee
        _refused(taker, _one(maker), _reason(Refusal.FEE_TOO_HIGH));
        taker.maxFeeBps = 50;
        _match(taker, maker);
        assertEq(_money(0), 1_000 * USDC - 400_000);
        assertEq(_money(1), 1_000 * USDC - 600_000 - 3_000);
        assertEq(ex.feesOwed(), 3_000);
    }

    /// One cent decides, for each of the four kinds of match.
    function testPricesMeetExactlyAndOneCentLessDoesNot() public {
        _pairs(10 * TOKEN); // 0 has YES, 1 has NO
        bytes memory nothing = abi.encodeWithSelector(ProbexExchange.NothingMatched.selector);
        for (uint8 p = 1; p < 100; p += 7) {
            if (p < 99) _refused(_order(1, BUY, NO, 99 - p, TOKEN), _one(_order(0, BUY, YES, p, TOKEN)), nothing);
            _match(_order(1, BUY, NO, 100 - p, TOKEN), _order(0, BUY, YES, p, TOKEN));
            _match(_order(1, SELL, NO, 100 - p, TOKEN), _order(0, SELL, YES, p, TOKEN));
            if (p == 99) continue;
            _refused(_order(1, SELL, NO, 100 - p, TOKEN), _one(_order(0, SELL, YES, p + 1, TOKEN)), nothing);
            _refused(_order(2, BUY, YES, p, TOKEN), _one(_order(0, SELL, YES, p + 1, TOKEN)), nothing);
            _refused(_order(0, SELL, YES, p + 1, TOKEN), _one(_order(2, BUY, YES, p, TOKEN)), nothing);
        }
        _exact();
    }

    function testFuzzPriceAmountAndRounding(uint8 a, uint8 b, uint32 x, uint32 y, uint8 kind) public {
        a = uint8(bound(a, 1, 99));
        b = uint8(bound(b, 1, 99));
        uint256 qa = bound(x, 1, 10_000) * 10_000;
        uint256 qb = bound(y, 1, 10_000) * 10_000;
        _pairs(100 * TOKEN); // 0 has YES, 1 has NO
        uint256[3] memory before = [_money(0), _money(1), ex.feesOwed()];
        kind = uint8(bound(kind, 0, 3));
        // 0 waits, 1 comes later: pair, end a pair, sale to a waiting buy, buy from a waiting sale.
        Order memory maker = _order(0, kind == 0 || kind == 2, kind != 2, a, qa);
        Order memory taker = _order(1, kind == 0 || kind == 3, kind == 3, b, qb);
        bool meets = kind == 0 ? a + b >= 100 : kind == 1 ? a + b <= 100 : kind == 2 ? b <= a : b >= a;
        if (!meets) {
            _refused(taker, _one(maker), abi.encodeWithSelector(ProbexExchange.NothingMatched.selector));
            return;
        }
        _match(taker, maker);
        _checkFill(maker, taker, qa < qb ? qa : qb, before);
    }

    function _checkFill(Order memory maker, Order memory taker, uint256 q, uint256[3] memory before) internal view {
        uint256 makerUsdc = q * maker.priceCents / 100;
        assertEq(q * maker.priceCents % 100, 0, "price times amount is exact");
        uint256 takerUsdc = maker.yes != taker.yes ? q - makerUsdc : makerUsdc;
        uint256 fee = ex.feesOwed() - before[2];
        assertGe(fee * 10_000, takerUsdc * 50);
        assertLt(fee * 10_000, takerUsdc * 50 + 10_000);
        assertEq(_money(0), maker.buy ? before[0] - makerUsdc : before[0] + makerUsdc);
        assertEq(_money(1), taker.buy ? before[1] - takerUsdc - fee : before[1] + takerUsdc - fee);
        // Nobody gets a worse price than signed.
        if (taker.buy) assertLe(takerUsdc, q * taker.priceCents / 100);
        else assertGe(takerUsdc, q * taker.priceCents / 100);
        _exact();
    }

    // ---------------------------------------------------------------- signatures

    function testAnyChangedFieldAnotherSignerOrAnotherChainIsRefused() public {
        Order memory good = _order(1, BUY, NO, 60, TOKEN);
        bytes memory sig = _sign(good);
        Order[] memory makers = _one(_order(0, BUY, YES, 40, TOKEN));
        bytes[] memory sigs = _signAll(makers);
        for (uint256 i; i < 8; ++i) {
            Order memory o = abi.decode(abi.encode(good), (Order));
            if (i == 0) o.wallet = wallets[2];
            if (i == 1) o.yes = true;
            if (i == 2) o.priceCents = 61;
            if (i == 3) o.amount += 10_000;
            if (i == 4) o.maxFeeBps = 60;
            if (i == 5) o.expiry += 1;
            if (i == 6) o.salt += 1;
            if (i == 7) vm.chainId(5042002);
            vm.expectRevert(_reason(Refusal.BAD_SIGNATURE));
            vm.prank(operator);
            ex.matchOrders(terms, o, sig, makers, sigs);
        }
        vm.chainId(5042);
        // The same order on another copy of the contract has another hash to sign.
        ProbexExchange other = new ProbexExchange(_setup());
        assertNotEq(other.digestOf(good), ex.digestOf(good));
        vm.prank(operator);
        ex.matchOrders(terms, good, sig, makers, sigs);
    }

    function testMalleableShortAndEmptySignaturesAreRefused() public {
        Order memory bad = _order(0, BUY, YES, 40, 2 * TOKEN);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(keys[0], ex.digestOf(bad));
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes[4] memory tries = [
            abi.encodePacked(r, bytes32(n - uint256(s)), v == 27 ? uint8(28) : uint8(27)), abi.encodePacked(r, s), bytes(""),
            abi.encodePacked(r, s, uint8(0))
        ];
        for (uint256 i; i < 4; ++i) {
            Order memory good = _order(2, BUY, YES, 50, 2 * TOKEN);
            Order memory taker = _order(1, BUY, NO, 60, 2 * TOKEN);
            bytes[] memory sigs = _signAll(_two(bad, good));
            sigs[0] = tries[i];
            _skipsWith(taker, _sign(taker), bad, good, sigs, Refusal.BAD_SIGNATURE);
        }
    }

    function testSmartWalletsCanTradeAndABadOneNeverStopsTheOthers() public {
        SmartWallet w = new SmartWallet(vm.addr(keys[0]), usdc, AT);
        usdc.mint(address(w), 100 * USDC);
        Order memory o = _order(0, BUY, YES, 40, 2 * TOKEN);
        o.wallet = address(w);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(keys[0], ex.digestOf(o));
        bytes memory good = abi.encodePacked(r, s, v);
        (v, r, s) = vm.sign(keys[1], ex.digestOf(o));
        for (uint256 i; i < 6; ++i) {
            w.setMode(SmartWallet.Mode(i % 5));
            Order memory other = _order(2, BUY, YES, 50, 2 * TOKEN);
            Order memory taker = _order(1, BUY, NO, 60, 2 * TOKEN);
            bytes memory sig = _sign(taker);
            bytes[] memory sigs = new bytes[](2);
            (sigs[0], sigs[1]) = (i == 0 ? abi.encodePacked(r, s, v) : good, _sign(other));
            if (i < 5) {
                _skipsWith(taker, sig, o, other, sigs, Refusal.BAD_SIGNATURE);
            } else {
                vm.prank(operator);
                ex.matchOrders(terms, taker, sig, _two(o, other), sigs);
                (uint256 yes,) = ex.positions(id, address(w));
                assertEq(yes, 2 * TOKEN);
            }
        }
        _exact();
    }

    /// A smart wallet that never stops uses its own share of the gas, not that of the orders after it.
    function testASmartWalletCannotUseUpTheGasOfTheOthers() public {
        SmartWallet w = new SmartWallet(vm.addr(keys[0]), usdc, AT);
        w.setMode(SmartWallet.Mode.BURNS_GAS);
        Order memory bad = _order(0, BUY, YES, 40, 2 * TOKEN);
        bad.wallet = address(w);
        Order memory good = _order(2, BUY, YES, 50, 2 * TOKEN);
        Order memory taker = _order(1, BUY, NO, 60, 2 * TOKEN);
        bytes[] memory sigs = new bytes[](2);
        (sigs[0], sigs[1]) = (new bytes(65), _sign(good));
        bytes memory data = abi.encodeCall(ex.matchOrders, (terms, taker, _sign(taker), _two(bad, good), sigs));
        uint256 s = vm.snapshotState();
        vm.prank(operator);
        (bool ok,) = AT.call{gas: 900_000}(data);
        assertTrue(ok);
        assertEq(ex.filled(ex.hashOrder(good)), 2 * TOKEN);
        vm.revertToState(s);
        // And it always gets its full share, or the whole call reverts: too little gas never looks like a bad signature.
        w.setMode(SmartWallet.Mode.HONEST);
        vm.prank(operator);
        bytes memory why;
        (ok, why) = AT.call{gas: 330_000}(data);
        assertFalse(ok);
        assertEq(why, abi.encodeWithSelector(ExchangeSettlement.OutOfGas.selector));
    }

    // ---------------------------------------------------------------- cancelling

    function testAUserCancelsOneOrAllOrdersWithoutProbex() public {
        Order memory maker = _order(0, BUY, YES, 40, 2 * TOKEN);
        _match(_order(1, BUY, NO, 60, TOKEN), maker); // half filled
        vm.prank(wallets[1]);
        vm.expectRevert(ProbexExchange.NotYourOrder.selector);
        ex.cancelOrder(maker);
        vm.prank(wallets[0]);
        ex.cancelOrder(maker);
        assertEq(ex.filled(ex.hashOrder(maker)), type(uint256).max);
        Order memory taker = _order(1, BUY, NO, 60, 2 * TOKEN);
        Order memory good = _order(2, BUY, YES, 50, 2 * TOKEN);
        bytes[] memory sigs = _signAll(_two(maker, good));
        _skipsWith(taker, _sign(taker), maker, good, sigs, Refusal.CANCELLED);

        Order memory old = _order(3, BUY, YES, 40, TOKEN);
        vm.prank(wallets[3]);
        ex.cancelAllOrders();
        _refused(_order(1, BUY, NO, 60, TOKEN), _one(old), abi.encodeWithSelector(ProbexExchange.NothingMatched.selector));
        old.epoch = 1;
        _match(_order(1, BUY, NO, 60, TOKEN), old);
        _exact();
    }

    function testMergingYourOwnPairGivesTheUsdcBack() public {
        _pairs(2 * TOKEN);
        _match(_order(0, BUY, NO, 70, TOKEN), _order(2, BUY, YES, 30, TOKEN)); // 0 now has 2 YES and 1 NO
        uint256 before = _money(0);
        vm.startPrank(wallets[0]);
        vm.expectRevert(ProbexExchange.InvalidAmount.selector);
        ex.merge(id, uint128(TOKEN + 10_000));
        vm.expectRevert(ProbexExchange.InvalidAmount.selector);
        ex.merge(id, 1);
        vm.expectRevert(ProbexExchange.InvalidAmount.selector);
        ex.merge(id, 0);
        ex.merge(id, uint128(TOKEN));
        vm.expectRevert(ExchangeSettlement.WrongStatus.selector);
        ex.merge(keccak256("never matched"), uint128(TOKEN));
        vm.stopPrank();
        assertEq(_money(0), before + USDC);
        assertEq(ex.totalLocked(), 2 * TOKEN);
        _exact();
    }

    // ---------------------------------------------------------------- limits, pause, roles

    function testLimitsPerOrderPerMarketAndInTotal() public {
        // 100 USDC per buy order, at its own price.
        _refused(_order(1, BUY, NO, 50, 200 * TOKEN + 10_000), _one(_order(0, BUY, YES, 50, TOKEN)), _reason(Refusal.TOO_LARGE));
        for (uint256 i; i < 5; ++i) _match(_order(1, BUY, NO, 50, 200 * TOKEN), _order(0, BUY, YES, 50, 200 * TOKEN));
        assertEq(ex.totalLocked(), 1_000 * USDC);
        // Full: no new pair, here or in another market. A waiting sale still matches, and a sale is never too large.
        Order memory taker = _order(2, BUY, NO, 50, 2 * TOKEN);
        Order[] memory makers = _two(_order(3, BUY, YES, 50, 2 * TOKEN), _order(1, SELL, NO, 50, 1_000 * TOKEN));
        _match(taker, makers);
        assertEq(ex.filled(ex.hashOrder(makers[0])), 0);
        assertEq(ex.filled(ex.hashOrder(makers[1])), 2 * TOKEN);
        // Ending a pair makes room again.
        _match(_order(1, SELL, NO, 50, 10 * TOKEN), _order(0, SELL, YES, 50, 10 * TOKEN));
        _match(_order(2, BUY, NO, 50, 10 * TOKEN), _order(3, BUY, YES, 50, 10 * TOKEN));
        terms = _terms("second market");
        id = ex.marketIdOf(terms);
        _refused(
            _order(2, BUY, NO, 50, TOKEN), _one(_order(3, BUY, YES, 50, TOKEN)),
            abi.encodeWithSelector(ProbexExchange.NothingMatched.selector)
        );
        _exact();
    }

    function testSeveralSmallMatchesInOneListCannotPassTheLimit() public {
        for (uint256 i; i < 4; ++i) _match(_order(1, BUY, NO, 50, 200 * TOKEN), _order(0, BUY, YES, 50, 200 * TOKEN));
        _match(_order(1, BUY, NO, 50, 190 * TOKEN), _order(0, BUY, YES, 50, 190 * TOKEN)); // room for 10
        Order[] memory makers = _two(_order(3, BUY, YES, 50, 8 * TOKEN), _order(0, BUY, YES, 50, 8 * TOKEN));
        _match(_order(2, BUY, NO, 50, 100 * TOKEN), makers);
        assertEq(ex.filled(ex.hashOrder(makers[0])), 8 * TOKEN);
        assertEq(ex.filled(ex.hashOrder(makers[1])), 2 * TOKEN); // up to the limit, and no further
        assertEq(ex.totalLocked(), 1_000 * TOKEN);
        _exact();
    }

    /// The room left is used in whole steps: 15 tokens and almost one more step.
    function testAWaitingOrderFillsUpToTheRoomOfTheMarket() public {
        vm.prank(pauser);
        ex.lowerLimits(ExchangeAccess.Limits(15e6, 15_009_999, 1_000e6));
        _fillsFifteen();
        assertEq(ex.totalLocked(), 15 * TOKEN);
    }

    function testAWaitingOrderFillsUpToTheRoomInTotal() public {
        _pairs(5 * TOKEN);
        terms = _terms("second market");
        id = ex.marketIdOf(terms);
        vm.prank(pauser);
        ex.lowerLimits(ExchangeAccess.Limits(15e6, 20_009_999, 20_009_999));
        _fillsFifteen();
        assertEq(ex.totalLocked(), 20 * TOKEN);
    }

    function _fillsFifteen() internal {
        Order memory maker = _order(0, BUY, YES, 50, 20 * TOKEN);
        Order memory taker = _order(1, BUY, NO, 50, 20 * TOKEN);
        _match(taker, maker);
        assertEq(ex.filled(ex.hashOrder(maker)), 15 * TOKEN);
        assertEq(ex.filled(ex.hashOrder(taker)), 15 * TOKEN);
        assertEq(ex.market(id).locked, 15 * TOKEN);
        // Less than one step is left: nothing fits, so the order is skipped.
        _refused(taker, _one(maker), abi.encodeWithSelector(ProbexExchange.NothingMatched.selector));
        // A sale needs no room.
        _match(_order(3, BUY, NO, 50, TOKEN), _order(1, SELL, NO, 50, TOKEN));
        // Ending a pair makes room, and the same two orders go on.
        _match(_order(3, SELL, NO, 50, TOKEN), _order(0, SELL, YES, 50, TOKEN));
        _match(taker, maker);
        assertEq(ex.filled(ex.hashOrder(maker)), 16 * TOKEN);
        assertEq(ex.filled(ex.hashOrder(taker)), 16 * TOKEN);
        _exact();
    }

    function testOnlyTheOperatorMatches() public {
        Order memory taker = _order(1, BUY, NO, 60, TOKEN);
        Order[] memory makers = _one(_order(0, BUY, YES, 40, TOKEN));
        bytes memory sig = _sign(taker);
        bytes[] memory sigs = _signAll(makers);
        address[5] memory others = [admin, proposer, arbiter, pauser, wallets[0]];
        for (uint256 i; i < 5; ++i) {
            vm.expectRevert(
                abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, others[i], ex.OPERATOR_ROLE())
            );
            vm.prank(others[i]);
            ex.matchOrders(terms, taker, sig, makers, sigs);
        }
    }

    function testAPauseStopsMatchesAndNothingElse() public {
        _pairs(TOKEN);
        _match(_order(0, BUY, NO, 70, TOKEN), _order(2, BUY, YES, 30, TOKEN));
        bytes memory why = abi.encodeWithSelector(ProbexExchange.Paused.selector);
        vm.prank(pauser);
        ex.setMarketPaused(id, true);
        _refused(_order(1, BUY, NO, 60, TOKEN), _one(_order(0, BUY, YES, 40, TOKEN)), why);
        vm.prank(pauser);
        ex.setMarketPaused(id, false);
        vm.prank(pauser);
        ex.setPaused(true);
        _refused(_order(1, BUY, NO, 60, TOKEN), _one(_order(0, BUY, YES, 40, TOKEN)), why);
        vm.prank(wallets[0]);
        ex.merge(id, uint128(TOKEN));
        vm.prank(wallets[0]);
        ex.cancelAllOrders();
        _result(Outcome.YES);
        _payAll();
        ex.sendFees();
        assertEq(usdc.balanceOf(AT), 0);
    }

    function testAPayoutToABlockedSellerIsKeptAndTheMatchGoesOn() public {
        _pairs(2 * TOKEN);
        Order memory sale = _order(0, SELL, YES, 40, 2 * TOKEN);
        usdc.setBlocked(wallets[0], true);
        _match(_order(2, BUY, YES, 50, 2 * TOKEN), sale);
        assertEq(ex.unpaid(wallets[0]), 800_000);
        _exact();
        vm.expectRevert();
        ex.sendUnpaid(wallets[0]);
        usdc.setBlocked(wallets[0], false);
        uint256 before = _money(0);
        ex.sendUnpaid(wallets[0]);
        assertEq(_money(0), before + 800_000);
        vm.expectRevert(ExchangeSettlement.NothingToDo.selector);
        ex.sendUnpaid(wallets[0]);
        _exact();
    }

    // ---------------------------------------------------------------- reentrancy and gas

    /// Every function that moves something is closed while a transfer is running, also for the operator.
    function testATransferCannotCallBackIn() public {
        _pairs(2 * TOKEN);
        _match(_order(0, BUY, NO, 70, TOKEN), _order(2, BUY, YES, 30, TOKEN));
        bytes4 closed = ReentrancyGuard.ReentrancyGuardReentrantCall.selector;
        Order memory o = _order(0, BUY, YES, 40, TOKEN);
        address[] memory none = new address[](1);
        bytes[7] memory calls = [
            abi.encodeCall(ex.merge, (id, uint128(TOKEN))), abi.encodeCall(ex.cancelOrder, (o)), abi.encodeCall(ex.cancelAllOrders, ()),
            abi.encodeCall(ex.sendFees, ()), abi.encodeCall(ex.sendUnpaid, (wallets[0])), abi.encodeCall(ex.payOut, (id, none)),
            abi.encodeCall(ex.dispute, (id))
        ];
        for (uint256 i; i < 7; ++i) {
            Relay relay = new Relay(AT);
            usdc.setHook(address(relay), abi.encodeCall(Relay.go, (calls[i])));
            _match(_order(1, BUY, NO, 60, TOKEN), _order(3, BUY, YES, 40, TOKEN));
            assertEq(relay.answer(), abi.encodeWithSelector(closed));
        }
        _exact();
    }

    /// If USDC ever became very expensive, enough gas could be left after a transfer ran out of it to go on without it.
    function testATransferThatRunsOutOfGasIsNotARefusal() public {
        usdc.setSlow(wallets[0], 20_000_000);
        Order memory taker = _order(1, BUY, NO, 60, 4 * TOKEN);
        Order[] memory makers = _two(_order(0, BUY, YES, 40, 2 * TOKEN), _order(2, BUY, YES, 40, 2 * TOKEN));
        bytes memory data = abi.encodeCall(ex.matchOrders, (terms, taker, _sign(taker), makers, _signAll(makers)));
        vm.prank(operator);
        (bool ok, bytes memory why) = AT.call{gas: 19_500_000}(data);
        assertFalse(ok);
        assertEq(why, abi.encodeWithSelector(ExchangeSettlement.OutOfGas.selector));
        vm.prank(operator);
        (ok,) = AT.call{gas: 25_000_000}(data);
        assertTrue(ok);
        _result(Outcome.YES);
        address[] memory one = new address[](1);
        one[0] = wallets[0];
        (ok, why) = AT.call{gas: 19_500_000}(abi.encodeCall(ex.payOut, (id, one)));
        assertFalse(ok);
        assertEq(why, abi.encodeWithSelector(ExchangeSettlement.OutOfGas.selector));
    }

    /// With too little gas the whole call reverts. It never skips an order or keeps a payment back because gas ran out.
    function testTooLittleGasNeverSkipsAnOrderOrHoldsAPayment() public {
        _pairs(4 * TOKEN);
        Order memory taker = _order(2, BUY, YES, 50, 4 * TOKEN);
        Order[] memory makers = _two(_order(0, SELL, YES, 40, 2 * TOKEN), _order(1, BUY, NO, 60, 2 * TOKEN));
        bytes memory data = abi.encodeCall(ex.matchOrders, (terms, taker, _sign(taker), makers, _signAll(makers)));
        uint256 done;
        for (uint256 gas = 30_000; gas < 700_000; gas += 1_500) {
            uint256 s = vm.snapshotState();
            vm.prank(operator);
            (bool ok,) = AT.call{gas: gas}(data);
            if (ok) {
                ++done;
                assertEq(ex.filled(ex.hashOrder(makers[0])), 2 * TOKEN);
                assertEq(ex.filled(ex.hashOrder(makers[1])), 2 * TOKEN);
                assertEq(ex.totalUnpaid(), 0);
            }
            vm.revertToState(s);
        }
        assertGt(done, 50);
    }
}

contract Relay {
    address private immutable target;
    bytes public answer;

    constructor(address t) {
        target = t;
    }

    function go(bytes calldata data) external {
        (, answer) = target.call(data);
    }
}
