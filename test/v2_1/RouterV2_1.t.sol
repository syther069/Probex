// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ArcSignalMarketV2_1} from "../../src/contracts/v2_1/ArcSignalMarketV2_1.sol";
import {PredictionMarketAMMV2_1} from "../../src/contracts/v2_1/PredictionMarketAMMV2_1.sol";
import {ArcSignalRouterV2_1} from "../../src/contracts/v2_1/ArcSignalRouterV2_1.sol";
import {SettlementFixtureV2_1} from "./ArcSignalSettlementOracleV2_1.t.sol";

/// V2.1 router: buy and sell in one transaction with a deadline; buy with one EIP-3009 signature.
contract RouterV2_1Test is SettlementFixtureV2_1 {
    ArcSignalRouterV2_1 internal router;
    ArcSignalMarketV2_1 internal market;
    PredictionMarketAMMV2_1 internal amm;
    uint256 internal alicePk;
    address internal payer;

    function setUp() public {
        _deploy();
        router = new ArcSignalRouterV2_1(address(usdc), address(factory));
        market = _create("router");
        amm = PredictionMarketAMMV2_1(market.amm());
        (payer, alicePk) = makeAddrAndKey("payer");
        usdc.mint(payer, 1_000e6);
    }

    function _assertRouterEmpty() private view {
        assertEq(usdc.balanceOf(address(router)), 0, "router keeps no USDC");
        assertEq(IERC20(address(market.yesToken())).balanceOf(address(router)), 0, "router keeps no YES");
        assertEq(IERC20(address(market.noToken())).balanceOf(address(router)), 0, "router keeps no NO");
    }

    function testBuyYesInOneCall() public {
        (uint256 pairs, uint256 expectedOut) = router.quoteBuy(address(market), true, 20e6);
        assertGt(pairs, 0);
        uint256 before = usdc.balanceOf(payer);
        vm.startPrank(payer);
        usdc.approve(address(router), type(uint256).max);
        uint256 out = router.buy(address(market), true, 20e6, expectedOut, block.timestamp + 600, payer);
        vm.stopPrank();
        assertEq(out, expectedOut);
        assertEq(IERC20(address(market.yesToken())).balanceOf(payer), out);
        assertGt(out, pairs, "the unwanted side was swapped into more YES");
        assertLe(before - usdc.balanceOf(payer), 20e6, "never takes more than usdcIn; dust is refunded");
        _assertRouterEmpty();
    }

    function testBuyRefusesExpiredSlippedOrUnregistered() public {
        vm.startPrank(payer);
        usdc.approve(address(router), type(uint256).max);
        vm.expectRevert(ArcSignalRouterV2_1.Expired.selector);
        router.buy(address(market), true, 20e6, 0, block.timestamp - 1, payer);

        (, uint256 expectedOut) = router.quoteBuy(address(market), true, 20e6);
        vm.expectRevert(ArcSignalRouterV2_1.SlippageExceeded.selector);
        router.buy(address(market), true, 20e6, expectedOut + 1, block.timestamp + 600, payer);

        vm.expectRevert(ArcSignalRouterV2_1.UnregisteredMarket.selector);
        router.buy(alice, true, 20e6, 0, block.timestamp + 600, payer);
        vm.stopPrank();
    }

    function testBuyStopsAtTheTradingCutoff() public {
        vm.warp(market.closeTime() - market.tradingCutoff());
        vm.startPrank(payer);
        usdc.approve(address(router), type(uint256).max);
        vm.expectRevert();
        router.buy(address(market), true, 20e6, 0, block.timestamp + 600, payer);
        vm.stopPrank();
    }

    /// Smallest swap of the held side whose output, added to what is kept, makes equal pairs (the app's planSell).
    function _planSell(bool isYes, uint256 amount) private view returns (uint256 swapIn) {
        uint256 lo = 1;
        uint256 hi = amount;
        while (lo < hi) {
            uint256 mid = (lo + hi) / 2;
            uint256 out = amm.quoteExactInput(isYes, mid);
            if (out >= amount - mid) hi = mid;
            else lo = mid + 1;
        }
        return lo;
    }

    function testSellYesForUsdcInOneCall() public {
        vm.startPrank(payer);
        usdc.approve(address(router), type(uint256).max);
        uint256 bought = router.buy(address(market), true, 20e6, 0, block.timestamp + 600, payer);
        uint256 swapIn = _planSell(true, bought);
        uint256 out = amm.quoteExactInput(true, swapIn);
        uint256 expectedUsdc = out < bought - swapIn ? out : bought - swapIn;
        IERC20(address(market.yesToken())).approve(address(router), type(uint256).max);
        uint256 before = usdc.balanceOf(payer);
        uint256 got = router.sell(address(market), true, bought, swapIn, expectedUsdc, block.timestamp + 600, payer);
        vm.stopPrank();
        assertEq(got, expectedUsdc);
        assertEq(usdc.balanceOf(payer) - before, got);
        _assertRouterEmpty();
    }

    function testSellRefusesExpiredAndSlipped() public {
        vm.startPrank(payer);
        usdc.approve(address(router), type(uint256).max);
        uint256 bought = router.buy(address(market), true, 20e6, 0, block.timestamp + 600, payer);
        IERC20(address(market.yesToken())).approve(address(router), type(uint256).max);
        uint256 swapIn = _planSell(true, bought);
        vm.expectRevert(ArcSignalRouterV2_1.Expired.selector);
        router.sell(address(market), true, bought, swapIn, 0, block.timestamp - 1, payer);
        vm.expectRevert(ArcSignalRouterV2_1.SlippageExceeded.selector);
        router.sell(address(market), true, bought, swapIn, bought, block.timestamp + 600, payer);
        vm.stopPrank();
    }

    function _authorize(uint256 value, bytes32 nonce) private view returns (uint8 v, bytes32 r, bytes32 s) {
        bytes32 structHash = keccak256(
            abi.encode(usdc.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(), payer, address(router), value, 0, block.timestamp + 600, nonce)
        );
        (v, r, s) = vm.sign(alicePk, keccak256(abi.encodePacked(hex"1901", usdc.DOMAIN_SEPARATOR(), structHash)));
    }

    function testBuyWithOneSignatureAndNoApproval() public {
        (uint8 v, bytes32 r, bytes32 s) = _authorize(20e6, bytes32("n1"));
        ArcSignalRouterV2_1.Authorization memory auth =
            ArcSignalRouterV2_1.Authorization(0, block.timestamp + 600, bytes32("n1"), v, r, s);
        vm.prank(payer);
        uint256 out = router.buyWithAuthorization(address(market), false, 20e6, 0, block.timestamp + 600, payer, auth);
        assertEq(IERC20(address(market.noToken())).balanceOf(payer), out);
        assertEq(usdc.allowance(payer, address(router)), 0, "no approval was needed");
        _assertRouterEmpty();

        vm.prank(payer);
        vm.expectRevert(bytes("authorization used"));
        router.buyWithAuthorization(address(market), false, 20e6, 0, block.timestamp + 600, payer, auth);
    }

    function testSomeoneElseCannotSpendTheAuthorization() public {
        (uint8 v, bytes32 r, bytes32 s) = _authorize(20e6, bytes32("n2"));
        ArcSignalRouterV2_1.Authorization memory auth =
            ArcSignalRouterV2_1.Authorization(0, block.timestamp + 600, bytes32("n2"), v, r, s);
        vm.prank(alice);
        vm.expectRevert(bytes("invalid signature"));
        router.buyWithAuthorization(address(market), false, 20e6, 0, block.timestamp + 600, alice, auth);
    }
}
