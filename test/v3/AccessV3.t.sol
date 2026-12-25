// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {MarketCreationParams, MarketState, OraclePolicyVersionData} from "../../src/contracts/v3/ProbexTypesV3.sol";
import {ProbexFactoryV3} from "../../src/contracts/v3/ProbexFactoryV3.sol";
import {ProbexMarketV3} from "../../src/contracts/v3/ProbexMarketV3.sol";
import {ProbexPredictionMarketAMMV3} from "../../src/contracts/v3/ProbexPredictionMarketAMMV3.sol";
import {ProbexSettlementOracleV3} from "../../src/contracts/v3/ProbexSettlementOracleV3.sol";
import {ProbexCategoryRegistryV3} from "../../src/contracts/v3/ProbexCategoryRegistryV3.sol";
import {ProbexProtocolFeeControllerV3} from "../../src/contracts/v3/ProbexProtocolFeeControllerV3.sol";
import {SettlementFixtureV3} from "./ProbexSettlementOracleV3.t.sol";

/// Every restricted function, tried by every key that must not use it.
contract AccessV3Test is SettlementFixtureV3 {
    struct Guarded {
        address target;
        bytes data;
        address allowed;
    }

    address private admin = address(this);
    address private creator = makeAddr("creator");
    address private operator = makeAddr("operator");
    address private pauser = makeAddr("pauser");
    ProbexMarketV3 private market;
    ProbexProtocolFeeControllerV3 private fees;
    ProbexCategoryRegistryV3 private categories;

    function setUp() public {
        _deploy();
        factory.grantRole(factory.MARKET_CREATOR_ROLE(), creator);
        factory.grantRole(factory.RESOLUTION_OPERATOR_ROLE(), operator);
        factory.grantRole(factory.PAUSER_ROLE(), pauser);
        market = _createEarlyClose("access");
        fees = factory.feeController();
        categories = factory.categoryRegistry();
        factory.renounceRole(factory.MARKET_CREATOR_ROLE(), admin);
        factory.renounceRole(factory.RESOLUTION_OPERATOR_ROLE(), admin);
        factory.renounceRole(factory.PAUSER_ROLE(), admin);
    }

    function testNoKeyCanUseAnotherKeysFunctions() public {
        MarketCreationParams memory p = _params("more");
        MarketCreationParams[] memory list = new MarketCreationParams[](1);
        list[0] = p;
        address[] memory markets = new address[](1);
        markets[0] = address(market);
        bytes32[] memory reasons = new bytes32[](1);
        reasons[0] = keccak256("reason");
        OraclePolicyVersionData memory policy = policies.getVersion(1, 1);
        address f = address(factory);
        address o = address(oracle);
        address nobody = address(0);

        Guarded[34] memory g = [
            Guarded(f, abi.encodeCall(factory.createMarket, (p)), creator),
            Guarded(f, abi.encodeCall(factory.createMarkets, (list)), creator),
            Guarded(f, abi.encodeCall(factory.batchRequestResolution, (markets)), operator),
            Guarded(f, abi.encodeCall(factory.batchCloseEarly, (markets, reasons)), operator),
            Guarded(f, abi.encodeCall(factory.batchVoidExpired, (markets)), operator),
            Guarded(f, abi.encodeCall(factory.lowerCaps, (1e6, 1e6, 0)), pauser),
            Guarded(f, abi.encodeCall(factory.setGlobalExposurePaused, (true)), pauser),
            Guarded(f, abi.encodeCall(factory.setMarketExposurePaused, (address(market), true)), pauser),
            Guarded(f, abi.encodeCall(factory.scheduleCapRaise, (1e6, 1e6, 0)), admin),
            Guarded(f, abi.encodeCall(factory.applyCapRaise, ()), admin),
            Guarded(f, abi.encodeCall(factory.cancelCapRaise, ()), admin),
            Guarded(f, abi.encodeWithSignature("grantRole(bytes32,address)", factory.PAUSER_ROLE(), alice), admin),
            Guarded(f, abi.encodeWithSignature("beginDefaultAdminTransfer(address)", alice), admin),
            Guarded(f, abi.encodeWithSignature("changeDefaultAdminDelay(uint48)", 0), admin),
            Guarded(f, abi.encodeCall(factory.increaseExposure, (address(market), 1)), nobody),
            Guarded(f, abi.encodeCall(factory.decreaseExposure, (address(market), 1)), nobody),
            Guarded(o, abi.encodeCall(oracle.setProposer, (alice)), owner),
            Guarded(o, abi.encodeCall(oracle.setArbiter, (alice)), owner),
            Guarded(o, abi.encodeCall(oracle.setFactory, (alice)), nobody),
            Guarded(o, abi.encodeCall(oracle.proposeTreasury, (alice)), owner),
            Guarded(o, abi.encodeCall(oracle.cancelTreasuryChange, ()), owner),
            Guarded(o, abi.encodeCall(oracle.transferOwnership, (alice)), owner),
            Guarded(o, abi.encodeCall(oracle.acceptOwnership, ()), nobody),
            Guarded(o, abi.encodeCall(oracle.acceptTreasury, ()), nobody),
            Guarded(address(fees), abi.encodeCall(fees.proposeFeeVersion, (50, 100)), admin),
            Guarded(address(fees), abi.encodeCall(fees.activateFeeVersion, ()), admin),
            Guarded(address(fees), abi.encodeCall(fees.proposeTreasury, (alice)), admin),
            Guarded(address(fees), abi.encodeCall(fees.withdrawFees, (address(usdc), 1)), makeAddr("feeTreasury")),
            Guarded(address(policies), abi.encodeCall(policies.registerVersion, (9, 1, policy)), admin),
            Guarded(address(policies), abi.encodeCall(policies.setVersionActive, (1, 1, false)), admin),
            Guarded(address(categories), abi.encodeCall(categories.setVersionActive, (1, 1, false)), admin),
            Guarded(address(market), abi.encodeCall(market.closeEarly, (reasons[0])), nobody),
            Guarded(address(market), abi.encodeCall(market.mintPositionsFor, (alice, alice, 1e6)), nobody),
            Guarded(address(market), abi.encodeCall(market.onOracleSettled, (bytes32(0), 0)), nobody)
        ];
        address[9] memory keys =
            [admin, creator, operator, pauser, owner, proposer, arbiter, makeAddr("feeTreasury"), alice];
        for (uint256 i; i < g.length; ++i) {
            for (uint256 k; k < keys.length; ++k) {
                if (keys[k] == g[i].allowed) continue;
                vm.prank(keys[k]);
                (bool ok, bytes memory why) = g[i].target.call(g[i].data);
                assertFalse(ok, string.concat("call ", vm.toString(i), " by key ", vm.toString(k)));
                // Refused because of the key, not because the call would have failed anyway.
                bytes4 error = bytes4(why);
                assertTrue(
                    error == IAccessControl.AccessControlUnauthorizedAccount.selector
                        || error == ProbexSettlementOracleV3.Unauthorized.selector
                        || (g[i].target == address(fees) && error == ProbexProtocolFeeControllerV3.InvalidFee.selector)
                        || (g[i].allowed == nobody && error == ProbexFactoryV3.InvalidConfiguration.selector)
                        || (keys[k] == owner && error == ProbexSettlementOracleV3.InvalidState.selector),
                    string.concat("another reason: call ", vm.toString(i), " by key ", vm.toString(k))
                );
            }
        }
    }

    function testFeesReachOnlyTheTreasury() public {
        vm.startPrank(alice);
        usdc.approve(address(market), type(uint256).max);
        market.mintPositions(100e6, alice);
        vm.stopPrank();
        assertEq(fees.accruedFees(address(usdc)), 0.5e6, "0.5% of 100 USDC");
        vm.prank(makeAddr("feeTreasury"));
        fees.withdrawFees(address(usdc), 0.5e6);
        assertEq(usdc.balanceOf(makeAddr("feeTreasury")), 0.5e6);
        assertEq(usdc.balanceOf(address(fees)), 0);
    }

    function testPauseStopsNewExposureButNeverAnExit() public {
        vm.startPrank(alice);
        usdc.approve(address(market), type(uint256).max);
        market.mintPositions(10e6, alice);
        vm.stopPrank();
        ProbexPredictionMarketAMMV3 pool = ProbexPredictionMarketAMMV3(market.amm());

        vm.prank(pauser);
        factory.setMarketExposurePaused(address(market), true);
        assertTrue(market.exposurePaused());
        vm.startPrank(alice);
        vm.expectRevert(ProbexMarketV3.ExposurePaused.selector);
        market.mintPositions(1e6, alice);
        market.noToken().approve(address(pool), 1e6);
        vm.expectRevert(ProbexPredictionMarketAMMV3.MarketUnavailable.selector);
        pool.swapExactNoForYes(1e6, 0, alice);
        market.redeemPairs(5e6, alice);
        vm.stopPrank();
        pool.removeLiquidity(1e6, 0, 0, address(this));

        vm.warp(market.closeTime());
        bytes32 key = market.requestResolution();
        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
        vm.warp(block.timestamp + LIVENESS);
        market.settleResolution();
        vm.prank(alice);
        market.redeemWinning(5e6, alice);
        assertTrue(market.marketState() == MarketState.RESOLVED);
    }

    function testASwitchedOffPolicyStopsNewMarketsOnly() public {
        policies.setVersionActive(1, 1, false);
        vm.prank(creator);
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        factory.createMarket(_params("after-switch-off"));
        vm.warp(market.closeTime());
        market.requestResolution();
    }
}

/// A market created without a seed has an empty pool that anyone may open.
contract EmptyPoolV3Test is SettlementFixtureV3 {
    ProbexMarketV3 private market;
    ProbexPredictionMarketAMMV3 private pool;

    function setUp() public {
        _deploy();
        MarketCreationParams memory p = _params("empty");
        p.initialLiquidity = 0;
        (address m,) = factory.createMarket(p);
        market = ProbexMarketV3(m);
        pool = ProbexPredictionMarketAMMV3(market.amm());
        address[2] memory who = [address(this), alice];
        for (uint256 i; i < 2; ++i) {
            vm.startPrank(who[i]);
            usdc.approve(address(market), type(uint256).max);
            market.mintPositions(200e6, who[i]);
            market.yesToken().approve(address(pool), type(uint256).max);
            market.noToken().approve(address(pool), type(uint256).max);
            vm.stopPrank();
        }
    }

    function testFirstDepositSetsThePriceAndLocksTheFirstShares() public {
        vm.expectRevert(ProbexPredictionMarketAMMV3.InvalidAmount.selector);
        pool.addLiquidity(1_000, 1_000, 0, address(this));
        uint256 shares = pool.addLiquidity(100e6, 100e6, 100e6 - 1_000, address(this));
        assertEq(shares, 100e6 - 1_000);
        (uint256 yes, uint256 no) = pool.reserves();
        assertEq(yes, 100e6);
        assertEq(no, 100e6);
    }

    /// Somebody may open the pool first at any price. A deposit that expected an empty pool must then refuse, which is
    /// what its minimum shares are for.
    function testADepositForAnEmptyPoolRefusesAPoolSomebodyElseOpened() public {
        vm.prank(alice);
        pool.addLiquidity(200e6, 0.1e6, 0, alice);
        vm.expectRevert(ProbexPredictionMarketAMMV3.SlippageExceeded.selector);
        pool.addLiquidity(100e6, 100e6, 100e6 - 1_000, address(this));

        // Without minimum shares the deposit takes only what matches the pool, so nothing is given away.
        uint256 no = market.noToken().balanceOf(address(this));
        pool.addLiquidity(100e6, 100e6, 0, address(this));
        assertLe(no - market.noToken().balanceOf(address(this)), 0.06e6);
    }
}

/// The remaining paths: refusals at creation, cancelled changes, and what the app reads.
contract SmallPathsV3Test is SettlementFixtureV3 {
    ProbexMarketV3 private market;
    ProbexProtocolFeeControllerV3 private fees;

    function setUp() public {
        _deploy();
        market = _createEarlyClose("small");
        fees = factory.feeController();
    }

    function testBatchesReportAMarketTheFactoryNeverMade() public {
        address[] memory list = new address[](2);
        (list[0], list[1]) = (makeAddr("not a market"), address(market));
        bytes32[] memory reasons = new bytes32[](2);
        (reasons[0], reasons[1]) = (keccak256("a"), keccak256("b"));
        bytes4 selector = ProbexMarketV3.closeEarly.selector;
        vm.expectEmit(address(factory));
        emit ProbexFactoryV3.BatchResolutionAction(list[0], selector, false, bytes("UNREGISTERED_MARKET"));
        factory.batchCloseEarly(list, reasons);
        assertGt(market.closedEarlyAt(), 0);
        factory.batchRequestResolution(list);
        assertTrue(market.oracleRequestKey() != bytes32(0));
    }

    function testCreationRefusesAPauseAndUnknownVersions() public {
        MarketCreationParams[] memory list = new MarketCreationParams[](1);
        list[0] = _params("refused");
        factory.setGlobalExposurePaused(true);
        vm.expectRevert(ProbexFactoryV3.ExposurePaused.selector);
        factory.createMarkets(list);
        factory.setGlobalExposurePaused(false);
        list[0].categoryVersion = 2;
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        factory.createMarkets(list);
        list[0] = _params("refused");
        list[0].initialLiquidity = 1_000;
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        factory.createMarkets(list);
        list[0].initialLiquidity = 0;
        factory.createMarkets(list);
        assertEq(factory.allMarkets().length, 2);
        assertEq(factory.marketAt(0), address(market));
    }

    function testConstructorsRefuseMissingAddresses() public {
        address f = address(factory);
        vm.expectRevert(ProbexSettlementOracleV3.ZeroAddress.selector);
        new ProbexSettlementOracleV3(owner, proposer, arbiter, address(usdc), address(0));
        vm.expectRevert(ProbexPredictionMarketAMMV3.InvalidConfiguration.selector);
        new ProbexPredictionMarketAMMV3(address(market), address(fees), 5_000, 5_000, f);
        address[4] memory a =
            [address(factory.categoryRegistry()), address(policies), address(fees), address(factory.marketDeployer())];
        address d = address(factory.ammDeployer());
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        new ProbexFactoryV3(address(this), address(0), a[0], a[1], a[2], a[3], d, 1e6, 1e6, 0);
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        new ProbexFactoryV3(address(this), makeAddr("no code"), a[0], a[1], a[2], a[3], d, 1e6, 1e6, 0);
        vm.expectRevert(ProbexFactoryV3.InvalidConfiguration.selector);
        new ProbexFactoryV3(address(this), address(usdc), a[0], a[1], a[2], a[3], d, 2e6, 1e6, 0);
    }

    function testAScheduledChangeCanBeCancelled() public {
        fees.proposeFeeVersion(100, 100);
        fees.cancelFeeVersionProposal();
        fees.proposeTreasury(alice);
        fees.cancelTreasuryChange();
        vm.startPrank(owner);
        oracle.proposeTreasury(alice);
        oracle.cancelTreasuryChange();
        oracle.setArbiter(alice);
        vm.stopPrank();
        assertEq(oracle.arbiter(), alice);
        vm.warp(block.timestamp + 30 days);
        vm.expectRevert(ProbexProtocolFeeControllerV3.InvalidFee.selector);
        fees.activateFeeVersion();
        vm.startPrank(alice);
        vm.expectRevert(ProbexProtocolFeeControllerV3.InvalidTreasury.selector);
        fees.acceptTreasury();
        vm.expectRevert(ProbexSettlementOracleV3.Unauthorized.selector);
        oracle.acceptTreasury();
        vm.stopPrank();
    }

    /// The factory always sets this fee to 0. If a pool had one, it would reach the fee controller and not the traders.
    function testAPoolFeeGoesToTheFeeController() public {
        ProbexPredictionMarketAMMV3 pool =
            new ProbexPredictionMarketAMMV3(address(market), address(fees), 100, 100, address(this));
        usdc.approve(address(market), type(uint256).max);
        market.mintPositions(200e6, address(this));
        market.yesToken().approve(address(pool), type(uint256).max);
        market.noToken().approve(address(pool), type(uint256).max);
        pool.addLiquidity(100e6, 100e6, 0, address(this));
        pool.swapExactYesForNo(10e6, 0, address(this));
        pool.swapExactNoForYes(5e6, 0, address(this));
        pool.collectProtocolFees();
        assertEq(fees.accruedFees(address(market.yesToken())), 0.1e6);
        assertEq(fees.accruedFees(address(market.noToken())), 0.05e6);
        assertEq(pool.protocolFeesYes() + pool.protocolFeesNo(), 0);
    }

    function testWhatTheAppReads() public {
        assertEq(market.yesToken().decimals(), 6);
        assertEq(ProbexPredictionMarketAMMV3(market.amm()).decimals(), 6);
        assertTrue(market.marketStateIsOpen());
        assertEq(factory.categoryRegistry().getVersion(1, 1).nameHash, keccak256("CRYPTO"));
        assertTrue(oracle.isValidPrice(UNDETERMINED));
        assertFalse(oracle.isValidPrice(1));
        vm.warp(market.closeTime());
        bytes32 key = market.requestResolution();
        assertEq(oracle.getRequest(key).market, address(market));
        assertEq(oracle.getRequest(key).bond, BOND);
    }
}
