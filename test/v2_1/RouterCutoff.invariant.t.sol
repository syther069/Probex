// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MarketState} from "../../src/contracts/v2_1/ArcSignalTypesV2_1.sol";
import {ArcSignalFactoryV2_1} from "../../src/contracts/v2_1/ArcSignalFactoryV2_1.sol";
import {ArcSignalMarketV2_1} from "../../src/contracts/v2_1/ArcSignalMarketV2_1.sol";
import {PredictionMarketAMMV2_1} from "../../src/contracts/v2_1/PredictionMarketAMMV2_1.sol";
import {ArcSignalRouterV2_1} from "../../src/contracts/v2_1/ArcSignalRouterV2_1.sol";
import {SettlementFixtureV2_1, SettleMockUSDCV2_1} from "./ArcSignalSettlementOracleV2_1.t.sol";

/// Random traders, clock jumps and early closes against one V2.1 market and the router.
contract RouterCutoffHandlerV2_1 is Test {
    SettleMockUSDCV2_1 public immutable usdc;
    ArcSignalFactoryV2_1 public immutable factory;
    ArcSignalMarketV2_1 public immutable market;
    ArcSignalRouterV2_1 public immutable router;
    address public immutable operator;
    bool public exposureAddedWhileClosedToTrading;

    constructor(SettleMockUSDCV2_1 usdc_, ArcSignalFactoryV2_1 factory_, ArcSignalMarketV2_1 market_, ArcSignalRouterV2_1 router_, address operator_) {
        usdc = usdc_;
        factory = factory_;
        market = market_;
        router = router_;
        operator = operator_;
        usdc.approve(address(router), type(uint256).max);
        usdc.approve(address(market), type(uint256).max);
        IERC20(address(market.yesToken())).approve(address(router), type(uint256).max);
        IERC20(address(market.noToken())).approve(address(router), type(uint256).max);
    }

    function _guard(function() internal action) private {
        bool closedToTrading = !market.tradingOpen();
        uint256 before = market.collateralLiability();
        action();
        if (closedToTrading && market.collateralLiability() > before) exposureAddedWhileClosedToTrading = true;
    }

    uint256 private _amount;
    bool private _side;

    function buy(uint256 rawAmount, bool yes) external {
        _amount = bound(rawAmount, 1e6, 50e6);
        _side = yes;
        _guard(_buy);
    }

    function _buy() private {
        try router.buy(address(market), _side, _amount, 0, block.timestamp + 600, address(this)) {} catch {}
    }

    function mint(uint256 rawAmount) external {
        _amount = bound(rawAmount, 1, 50e6);
        _guard(_mint);
    }

    function _mint() private {
        try market.mintPositions(_amount, address(this)) {} catch {}
    }

    function merge(uint256 rawAmount) external {
        uint256 yes = IERC20(address(market.yesToken())).balanceOf(address(this));
        uint256 no = IERC20(address(market.noToken())).balanceOf(address(this));
        uint256 pairs = yes < no ? yes : no;
        if (pairs == 0) return;
        try market.redeemPairs(bound(rawAmount, 1, pairs), address(this)) {} catch {}
    }

    function sell(uint256 rawAmount, bool yes) external {
        uint256 held = IERC20(address(yes ? market.yesToken() : market.noToken())).balanceOf(address(this));
        if (held < 4) return;
        uint256 amount = bound(rawAmount, 4, held);
        try router.sell(address(market), yes, amount, amount / 2, 0, block.timestamp + 600, address(this)) {} catch {}
    }

    function warp(uint256 rawSeconds) external {
        // Small steps, so runs regularly land between the trading cutoff and the close.
        vm.warp(block.timestamp + bound(rawSeconds, 1, 1 hours));
    }

    /// Lands between the trading cutoff and the close, where only pair merges may still happen.
    function jumpIntoCutoffWindow(uint256 rawOffset) external {
        uint256 cutoffAt = market.closeTime() - market.tradingCutoff();
        if (block.timestamp >= cutoffAt) return;
        vm.warp(cutoffAt + bound(rawOffset, 0, market.tradingCutoff() - 1));
    }

    function closeEarly(uint256 seed) external {
        if (seed % 64 != 0) return; // rare, so most runs reach the cutoff window first
        address[] memory list = new address[](1);
        list[0] = address(market);
        vm.prank(operator);
        factory.batchCloseEarly(list);
    }
}

contract RouterCutoffInvariantV2_1Test is SettlementFixtureV2_1 {
    ArcSignalMarketV2_1 internal market;
    ArcSignalRouterV2_1 internal router;
    RouterCutoffHandlerV2_1 internal handler;

    function setUp() public {
        _deploy();
        market = _create("invariant");
        router = new ArcSignalRouterV2_1(address(usdc), address(factory));
        handler = new RouterCutoffHandlerV2_1(usdc, factory, market, router, address(this));
        usdc.mint(address(handler), 100_000e6);
        targetContract(address(handler));
    }

    function invariantCollateralCoversLiabilityAndReward() public view {
        assertEq(usdc.balanceOf(address(market)), market.collateralLiability() + market.oracleReward());
    }

    function invariantRouterNeverKeepsABalance() public view {
        assertEq(usdc.balanceOf(address(router)), 0);
        assertEq(IERC20(address(market.yesToken())).balanceOf(address(router)), 0);
        assertEq(IERC20(address(market.noToken())).balanceOf(address(router)), 0);
    }

    function invariantOutcomeSuppliesMatchLiabilityBeforeResolution() public view {
        assertTrue(market.marketState() != MarketState.RESOLVED);
        assertEq(IERC20(address(market.yesToken())).totalSupply(), market.collateralLiability());
        assertEq(IERC20(address(market.noToken())).totalSupply(), market.collateralLiability());
    }

    function invariantNoExposureAfterCutoffOrEarlyClose() public view {
        assertFalse(handler.exposureAddedWhileClosedToTrading());
    }
}
