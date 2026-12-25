// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Test} from "forge-std/Test.sol";
import {MarketState, BinaryOutcome} from "../../src/contracts/v3/ProbexTypesV3.sol";
import {ProbexFactoryV3} from "../../src/contracts/v3/ProbexFactoryV3.sol";
import {ProbexMarketV3} from "../../src/contracts/v3/ProbexMarketV3.sol";
import {ProbexPredictionMarketAMMV3} from "../../src/contracts/v3/ProbexPredictionMarketAMMV3.sol";
import {ProbexSettlementOracleV3} from "../../src/contracts/v3/ProbexSettlementOracleV3.sol";
import {ProbexRouterV3} from "../../src/contracts/v3/ProbexRouterV3.sol";
import {SettlementFixtureV3, SettleMockUSDCV3} from "./ProbexSettlementOracleV3.t.sol";

/// Three traders act on two markets from the first trade to the last claim, in any order the fuzzer picks. Calls that
/// a market refuses are skipped.
contract LifecycleHandlerV3 is Test {
    ProbexFactoryV3 private immutable factory;
    ProbexSettlementOracleV3 private immutable oracle;
    ProbexRouterV3 private immutable router;
    SettleMockUSDCV3 private immutable usdc;
    address private immutable proposer;
    address private immutable arbiter;
    ProbexMarketV3[2] public markets;
    address[3] public traders;

    constructor(
        ProbexFactoryV3 factory_,
        ProbexSettlementOracleV3 oracle_,
        ProbexRouterV3 router_,
        SettleMockUSDCV3 usdc_,
        address proposer_,
        address arbiter_,
        ProbexMarketV3[2] memory markets_
    ) {
        (factory, oracle, router, usdc, proposer, arbiter, markets) =
            (factory_, oracle_, router_, usdc_, proposer_, arbiter_, markets_);
        for (uint256 i; i < 3; ++i) {
            address t = makeAddr(string.concat("trader-", vm.toString(i)));
            traders[i] = t;
            usdc.mint(t, 5_000e6);
            vm.startPrank(t);
            usdc.approve(address(router), type(uint256).max);
            usdc.approve(address(oracle), type(uint256).max);
            for (uint256 m; m < 2; ++m) {
                ProbexMarketV3 market = markets[m];
                usdc.approve(address(market), type(uint256).max);
                market.yesToken().approve(address(router), type(uint256).max);
                market.noToken().approve(address(router), type(uint256).max);
                market.yesToken().approve(market.amm(), type(uint256).max);
                market.noToken().approve(market.amm(), type(uint256).max);
            }
            vm.stopPrank();
        }
    }

    function _pick(uint256 seed) private returns (ProbexMarketV3 market, address trader) {
        market = markets[seed % 2];
        trader = traders[(seed / 2) % 3];
        vm.startPrank(trader);
    }

    function buy(uint256 seed, uint256 amount, bool yes) external {
        (ProbexMarketV3 market, address trader) = _pick(seed);
        try router.buy(address(market), yes, bound(amount, 1e6, 300e6), 0, block.timestamp, trader) {} catch {}
        vm.stopPrank();
    }

    function sell(uint256 seed, uint256 amount, uint256 part, bool yes) external {
        (ProbexMarketV3 market, address trader) = _pick(seed);
        amount = bound(amount, 0, (yes ? market.yesToken() : market.noToken()).balanceOf(trader));
        try router.sell(address(market), yes, amount, amount * bound(part, 1, 99) / 100, 0, block.timestamp, trader) {}
            catch {}
        vm.stopPrank();
    }

    function mintPairs(uint256 seed, uint256 amount) external {
        (ProbexMarketV3 market, address trader) = _pick(seed);
        try market.mintPositions(bound(amount, 1, 300e6), trader) {} catch {}
        vm.stopPrank();
    }

    function redeemPairs(uint256 seed, uint256 amount) external {
        (ProbexMarketV3 market, address trader) = _pick(seed);
        try market.redeemPairs(bound(amount, 0, market.yesToken().balanceOf(trader)), trader) {} catch {}
        vm.stopPrank();
    }

    function addLiquidity(uint256 seed, uint256 yesAmount, uint256 noAmount) external {
        (ProbexMarketV3 market, address trader) = _pick(seed);
        yesAmount = bound(yesAmount, 0, market.yesToken().balanceOf(trader));
        noAmount = bound(noAmount, 0, market.noToken().balanceOf(trader));
        try ProbexPredictionMarketAMMV3(market.amm()).addLiquidity(yesAmount, noAmount, 0, trader) {} catch {}
        vm.stopPrank();
    }

    function removeLiquidity(uint256 seed, uint256 shares) external {
        (ProbexMarketV3 market, address trader) = _pick(seed);
        ProbexPredictionMarketAMMV3 pool = ProbexPredictionMarketAMMV3(market.amm());
        try pool.removeLiquidity(bound(shares, 0, pool.balanceOf(trader)), 0, 0, trader) {} catch {}
        vm.stopPrank();
    }

    function propose(uint256 seed, uint256 result) external {
        ProbexMarketV3 market = markets[seed % 2];
        try market.requestResolution() {} catch {}
        int256 price = result % 3 == 0 ? int256(1e18) : result % 3 == 1 ? int256(0) : int256(5e17);
        bytes32 key = market.oracleRequestKey();
        vm.prank(proposer);
        try oracle.proposeOutcome(key, price) {} catch {}
    }

    function dispute(uint256 seed) external {
        (ProbexMarketV3 market,) = _pick(seed);
        try oracle.disputeOutcome(market.oracleRequestKey()) {} catch {}
        vm.stopPrank();
    }

    function rule(uint256 seed, uint256 result, bool toDisputer) external {
        bytes32 key = markets[seed % 2].oracleRequestKey();
        int256 price = result % 3 == 0 ? int256(1e18) : result % 3 == 1 ? int256(0) : int256(5e17);
        vm.startPrank(arbiter);
        try oracle.arbitrate(key, price) {} catch {}
        try oracle.releaseHeldBond(key, toDisputer) {} catch {}
        vm.stopPrank();
    }

    function finish(uint256 seed) external {
        ProbexMarketV3 market = markets[seed % 2];
        try market.settleResolution() {} catch {}
        try market.voidExpiredMarket() {} catch {}
        try oracle.closeVoided(market.oracleRequestKey()) {} catch {}
    }

    /// Takes one market from wherever it is to its end, so runs spend enough calls on claims.
    function end(uint256 seed, uint256 result) external {
        ProbexMarketV3 market = markets[seed % 2];
        if (block.timestamp < market.closeTime()) vm.warp(market.closeTime());
        this.propose(seed, result);
        vm.warp(block.timestamp + 2 hours);
        this.finish(seed);
    }

    function claim(uint256 seed, uint256 amount, uint256 other) external {
        (ProbexMarketV3 market, address trader) = _pick(seed);
        uint256 yes = market.yesToken().balanceOf(trader);
        uint256 no = market.noToken().balanceOf(trader);
        if (market.marketState() == MarketState.RESOLVED) {
            amount = bound(amount, 0, market.outcome() == BinaryOutcome.YES ? yes : no);
            try market.redeemWinning(amount, trader) {} catch {}
        } else {
            try market.redeemVoided(bound(amount, 0, yes), bound(other, 0, no), trader) {} catch {}
        }
        vm.stopPrank();
    }

    function pass(uint256 time) external {
        vm.warp(block.timestamp + bound(time, 1 minutes, 20 hours));
    }
}

/// forge-config: default.invariant.runs = 128
/// forge-config: default.invariant.depth = 80
/// forge-config: arc.invariant.runs = 128
/// forge-config: arc.invariant.depth = 80
contract LifecycleV3Invariant is SettlementFixtureV3 {
    LifecycleHandlerV3 private handler;
    ProbexMarketV3[2] private markets;

    function setUp() public {
        _deploy();
        markets = [_create("life-a"), _create("life-b")];
        ProbexRouterV3 router = new ProbexRouterV3(address(usdc), address(factory));
        handler = new LifecycleHandlerV3(factory, oracle, router, usdc, proposer, arbiter, markets);
        targetContract(address(handler));
    }

    function _owed(ProbexMarketV3 market) private view returns (uint256 atMost) {
        uint256 yes = market.yesToken().totalSupply();
        uint256 no = market.noToken().totalSupply();
        MarketState state = market.marketState();
        if (state == MarketState.VOIDED) return (yes + no) / 2;
        if (state == MarketState.RESOLVED) return market.outcome() == BinaryOutcome.YES ? yes : no;
        assertEq(yes, no, "pairs are minted and merged together");
        return yes;
    }

    /// Every market can pay everything it owes, and the factory's totals match the markets.
    function invariantEveryMarketCanPayEverythingItOwes() public view {
        uint256 total;
        for (uint256 i; i < 2; ++i) {
            ProbexMarketV3 market = markets[i];
            uint256 liability = market.collateralLiability();
            assertGe(liability, _owed(market), "liability covers what holders can claim");
            assertGe(usdc.balanceOf(address(market)), liability, "USDC covers the liability");
            assertEq(factory.marketOutstandingCollateral(address(market)), liability, "factory total per market");
            total += liability;
        }
        assertEq(factory.totalOutstandingCollateral(), total, "factory total");
    }

    /// The oracle holds exactly the bonds and rewards of open requests and the bonds it keeps for the arbiter.
    function invariantTheOracleHoldsExactlyWhatItOwes() public view {
        uint256 owed;
        for (uint256 i; i < 2; ++i) {
            bytes32 key = markets[i].oracleRequestKey();
            if (key == bytes32(0)) continue;
            ProbexSettlementOracleV3.Request memory r = oracle.getRequest(key);
            if (r.state != ProbexSettlementOracleV3.RequestState.SETTLED) owed += r.reward;
            if (r.state == ProbexSettlementOracleV3.RequestState.DISPUTED) owed += r.bond;
            owed += oracle.heldBond(key);
        }
        assertEq(usdc.balanceOf(address(oracle)), owed);
    }

    /// At the end of a run every trader takes out everything, in any state the markets are in.
    function afterInvariant() public {
        for (uint256 m; m < 2; ++m) {
            ProbexMarketV3 market = markets[m];
            vm.warp(block.timestamp + 60 days);
            try market.settleResolution() {} catch {}
            try market.voidExpiredMarket() {} catch {}
            for (uint256 i; i < 3; ++i) {
                _takeEverything(market, handler.traders(i));
            }
            _takeEverything(market, address(this));
            // What is left belongs to the pool's locked first shares, plus rounding of half units in a cancelled market.
            address pool = market.amm();
            uint256 yes = market.yesToken().balanceOf(pool);
            uint256 no = market.noToken().balanceOf(pool);
            uint256 locked = market.marketState() == MarketState.VOIDED
                ? (yes + no) / 2
                : market.outcome() == BinaryOutcome.YES ? yes : no;
            assertLe(market.collateralLiability(), locked + 8, "a trader could not take everything out");
        }
    }

    function _takeEverything(ProbexMarketV3 market, address who) private {
        ProbexPredictionMarketAMMV3 pool = ProbexPredictionMarketAMMV3(market.amm());
        vm.startPrank(who);
        uint256 shares = pool.balanceOf(who);
        if (shares > 0) try pool.removeLiquidity(shares, 0, 0, who) {} catch {}
        uint256 yes = market.yesToken().balanceOf(who);
        uint256 no = market.noToken().balanceOf(who);
        if (market.marketState() == MarketState.VOIDED) {
            if (yes + no > 1) market.redeemVoided(yes, no, who);
        } else {
            uint256 won = market.outcome() == BinaryOutcome.YES ? yes : no;
            if (won > 0) market.redeemWinning(won, who);
        }
        vm.stopPrank();
    }
}
