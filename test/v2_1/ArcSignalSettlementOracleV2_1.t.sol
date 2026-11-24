// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {
    MarketCreationParams,
    MarketState,
    OracleState,
    BinaryOutcome,
    OraclePolicyVersionData
} from "../../src/contracts/v2_1/ArcSignalTypesV2_1.sol";
import {CategoryRegistryV2_1} from "../../src/contracts/v2_1/CategoryRegistryV2_1.sol";
import {OraclePolicyRegistryV2_1} from "../../src/contracts/v2_1/OraclePolicyRegistryV2_1.sol";
import {ProtocolFeeControllerV2_1} from "../../src/contracts/v2_1/ProtocolFeeControllerV2_1.sol";
import {ArcSignalFactoryV2_1} from "../../src/contracts/v2_1/ArcSignalFactoryV2_1.sol";
import {ArcSignalMarketV2_1} from "../../src/contracts/v2_1/ArcSignalMarketV2_1.sol";
import {ArcSignalMarketDeployerV2_1} from "../../src/contracts/v2_1/ArcSignalMarketDeployerV2_1.sol";
import {PredictionMarketAMMDeployerV2_1} from "../../src/contracts/v2_1/PredictionMarketAMMDeployerV2_1.sol";
import {ArcSignalSettlementOracleV2_1} from "../../src/contracts/v2_1/ArcSignalSettlementOracleV2_1.sol";

contract SettleMockUSDCV2_1 is ERC20 {
    constructor() ERC20("Mock USDC", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address account, uint256 amount) external {
        _mint(account, amount);
    }

    // EIP-3009 receiveWithAuthorization, as Arc's USDC documents it (EIP-712 domain name "USDC", version "2").
    bytes32 public constant RECEIVE_WITH_AUTHORIZATION_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    mapping(address authorizer => mapping(bytes32 nonce => bool used)) public authorizationState;

    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("USDC"),
                keccak256("2"),
                block.chainid,
                address(this)
            )
        );
    }

    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        require(to == msg.sender, "caller must be the payee");
        require(block.timestamp > validAfter && block.timestamp < validBefore, "authorization not valid now");
        require(!authorizationState[from][nonce], "authorization used");
        bytes32 digest = keccak256(
            abi.encodePacked(
                hex"1901",
                DOMAIN_SEPARATOR(),
                keccak256(abi.encode(RECEIVE_WITH_AUTHORIZATION_TYPEHASH, from, to, value, validAfter, validBefore, nonce))
            )
        );
        require(ecrecover(digest, v, r, s) == from && from != address(0), "invalid signature");
        authorizationState[from][nonce] = true;
        _transfer(from, to, value);
    }
}

/// Shared deployment: the real factory wired to ArcSignalSettlementOracleV2_1 as policy 1 v1.
abstract contract SettlementFixtureV2_1 is Test {
    int256 internal constant YES = 1e18;
    int256 internal constant NO = 0;
    int256 internal constant UNDETERMINED = 5e17;
    uint64 internal constant LIVENESS = 2 hours;
    uint128 internal constant BOND = 10e6;
    uint256 internal constant REWARD = 1e6;

    SettleMockUSDCV2_1 internal usdc;
    ArcSignalSettlementOracleV2_1 internal oracle;
    ArcSignalFactoryV2_1 internal factory;
    OraclePolicyRegistryV2_1 internal policies;

    address internal owner = makeAddr("owner");
    address internal proposer = makeAddr("proposer");
    address internal arbiter = makeAddr("arbiter");
    address internal treasury = makeAddr("treasury");
    address internal disputer = makeAddr("disputer");
    address internal alice = makeAddr("alice");

    function _deploy() internal {
        usdc = new SettleMockUSDCV2_1();
        oracle = new ArcSignalSettlementOracleV2_1(owner, proposer, arbiter, address(usdc), treasury);
        CategoryRegistryV2_1 categories = new CategoryRegistryV2_1(address(this));
        policies = new OraclePolicyRegistryV2_1(address(this));
        ProtocolFeeControllerV2_1 fees = new ProtocolFeeControllerV2_1(address(this), makeAddr("feeTreasury"));
        fees.registerFeeVersion(50, 100);
        categories.registerVersion(1, 1, keccak256("CRYPTO"), keccak256("binary-v1"), "ipfs://category/crypto/v1");
        policies.registerVersion(
            1,
            1,
            OraclePolicyVersionData({
                adapter: address(oracle),
                oracle: address(oracle),
                bondCurrency: address(usdc),
                identifier: bytes32("ARCSIGNAL_YES_NO"),
                minLiveness: 1 hours,
                maxLiveness: 7 days,
                minBond: BOND,
                rulesHash: keccak256("settlement-rules-v1"),
                rulesURI: "ipfs://oracle/settlement/v1",
                activeForNewMarkets: true
            })
        );
        ArcSignalMarketDeployerV2_1 marketDeployer = new ArcSignalMarketDeployerV2_1(address(this));
        PredictionMarketAMMDeployerV2_1 ammDeployer = new PredictionMarketAMMDeployerV2_1(address(this));
        factory = new ArcSignalFactoryV2_1(
            address(this),
            address(usdc),
            address(categories),
            address(policies),
            address(fees),
            address(marketDeployer),
            address(ammDeployer),
            100_000e6,
            150_000e6,
            10_000e6
        );
        marketDeployer.bindFactory(address(factory));
        ammDeployer.bindFactory(address(factory));
        vm.prank(owner);
        oracle.setFactory(address(factory));
        usdc.mint(address(this), 10_000e6);
        usdc.approve(address(factory), type(uint256).max);
        usdc.mint(alice, 1_000e6);
        usdc.mint(disputer, 1_000e6);
        vm.prank(disputer);
        usdc.approve(address(oracle), type(uint256).max);
    }

    function _params(string memory name) internal view returns (MarketCreationParams memory) {
        uint64 close = uint64(block.timestamp + 1 days);
        return MarketCreationParams({
                marketId: keccak256(bytes(name)),
                metadataSchemaVersion: 1,
                categoryId: 1,
                categoryVersion: 1,
                oraclePolicyId: 1,
                oraclePolicyVersion: 1,
                closeTime: close,
                liveness: LIVENESS,
                voidAfter: close + 4 hours + 48 hours,
                proposerBond: BOND,
                oracleReward: uint128(REWARD),
                termsHash: keccak256(abi.encode(name, "terms")),
                resolutionSourceHash: keccak256(abi.encode(name, "source")),
                ancillaryData: abi.encode("Will BTC be at or above $60,000?", name),
                metadataURI: string.concat("ipfs://market/", name),
                thesisPredictsYes: true,
                initialLiquidity: 100e6,
                tradingCutoff: 15 minutes
            });
    }

    function _create(string memory name) internal returns (ArcSignalMarketV2_1 market) {
        (address m,) = factory.createMarket(_params(name));
        market = ArcSignalMarketV2_1(m);
    }

    /// Creates a market, lets alice buy YES+NO pairs, closes it and requests resolution.
    function _closedAndRequested(string memory name) internal returns (ArcSignalMarketV2_1 market, bytes32 key) {
        market = _create(name);
        vm.startPrank(alice);
        usdc.approve(address(market), type(uint256).max);
        market.mintPositions(50e6, alice);
        vm.stopPrank();
        vm.warp(market.closeTime());
        key = market.requestResolution();
    }
}

contract ArcSignalSettlementOracleV2_1Test is SettlementFixtureV2_1 {
    function setUp() public {
        _deploy();
    }

    function testFactoryAcceptsOracleAsItsOwnAdapter() public {
        assertEq(oracle.oracle(), address(oracle));
        ArcSignalMarketV2_1 market = _create("accepted");
        assertEq(address(market.oracleAdapter()), address(oracle));
    }

    function testHappyPathYesPaysWinners() public {
        (ArcSignalMarketV2_1 market, bytes32 key) = _closedAndRequested("yes");
        assertEq(market.oracleRequestKey(), key);
        assertEq(usdc.balanceOf(address(oracle)), REWARD);

        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
        assertEq(uint256(market.oracleState()), uint256(OracleState.PROPOSED));

        vm.warp(block.timestamp + LIVENESS);
        market.settleResolution();
        assertEq(uint256(market.marketState()), uint256(MarketState.RESOLVED));
        assertEq(uint256(market.outcome()), uint256(BinaryOutcome.YES));
        assertEq(usdc.balanceOf(treasury), REWARD, "reward goes to treasury");

        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        market.redeemWinning(50e6, alice);
        assertEq(usdc.balanceOf(alice) - before, 50e6, "winning YES redeems 1:1");
    }

    function testOnlyProposerCanPropose() public {
        (, bytes32 key) = _closedAndRequested("auth");
        int256 yes = YES;
        vm.expectRevert(ArcSignalSettlementOracleV2_1.Unauthorized.selector);
        vm.prank(alice);
        oracle.proposeOutcome(key, yes);
        vm.expectRevert(ArcSignalSettlementOracleV2_1.Unauthorized.selector);
        vm.prank(arbiter);
        oracle.proposeOutcome(key, yes);
    }

    function testInvalidPriceAndUnknownRequestRevert() public {
        (, bytes32 key) = _closedAndRequested("price");
        vm.startPrank(proposer);
        vm.expectRevert(ArcSignalSettlementOracleV2_1.InvalidPrice.selector);
        oracle.proposeOutcome(key, 42);
        vm.expectRevert(ArcSignalSettlementOracleV2_1.InvalidRequest.selector);
        oracle.proposeOutcome(keccak256("nope"), YES);
        vm.stopPrank();
    }

    function testNoReproposalAfterProposeOrDispute() public {
        (, bytes32 key) = _closedAndRequested("repropose");
        vm.startPrank(proposer);
        oracle.proposeOutcome(key, YES);
        vm.expectRevert(ArcSignalSettlementOracleV2_1.InvalidState.selector);
        oracle.proposeOutcome(key, NO);
        vm.stopPrank();
        vm.prank(disputer);
        oracle.disputeOutcome(key);
        vm.expectRevert(ArcSignalSettlementOracleV2_1.InvalidState.selector);
        vm.prank(proposer);
        oracle.proposeOutcome(key, NO);
    }

    function testSettleBeforeLivenessReverts() public {
        (ArcSignalMarketV2_1 market, bytes32 key) = _closedAndRequested("early");
        vm.prank(proposer);
        oracle.proposeOutcome(key, NO);
        vm.warp(block.timestamp + LIVENESS - 1);
        vm.expectRevert(ArcSignalSettlementOracleV2_1.LivenessNotExpired.selector);
        oracle.settle(key);
        vm.expectRevert(ArcSignalSettlementOracleV2_1.LivenessNotExpired.selector);
        market.settleResolution();
    }

    function testDoubleSettleReverts() public {
        (, bytes32 key) = _closedAndRequested("double");
        vm.prank(proposer);
        oracle.proposeOutcome(key, NO);
        vm.warp(block.timestamp + LIVENESS);
        oracle.settle(key);
        vm.expectRevert(ArcSignalSettlementOracleV2_1.InvalidState.selector);
        oracle.settle(key);
    }

    function testDisputeAfterLivenessReverts() public {
        (, bytes32 key) = _closedAndRequested("late-dispute");
        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
        vm.warp(block.timestamp + LIVENESS);
        vm.expectRevert(ArcSignalSettlementOracleV2_1.LivenessExpired.selector);
        vm.prank(disputer);
        oracle.disputeOutcome(key);
    }

    function testDisputeFreezesUntilArbitrated() public {
        (ArcSignalMarketV2_1 market, bytes32 key) = _closedAndRequested("frozen");
        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
        vm.prank(disputer);
        oracle.disputeOutcome(key);
        assertEq(uint256(market.oracleState()), uint256(OracleState.DISPUTED));
        assertEq(usdc.balanceOf(address(oracle)), REWARD + BOND);
        vm.warp(block.timestamp + LIVENESS);
        vm.expectRevert(ArcSignalSettlementOracleV2_1.InvalidState.selector);
        oracle.settle(key);
        vm.expectRevert(ArcSignalSettlementOracleV2_1.Unauthorized.selector);
        vm.prank(alice);
        oracle.arbitrate(key, NO);
    }

    function testArbiterOverturnsAndRefundsDisputer() public {
        (ArcSignalMarketV2_1 market, bytes32 key) = _closedAndRequested("overturn");
        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
        uint256 before = usdc.balanceOf(disputer);
        vm.prank(disputer);
        oracle.disputeOutcome(key);
        vm.prank(arbiter);
        oracle.arbitrate(key, NO);
        assertEq(uint256(market.outcome()), uint256(BinaryOutcome.NO));
        assertEq(uint256(market.marketState()), uint256(MarketState.RESOLVED));
        assertEq(usdc.balanceOf(disputer), before, "bond refunded when the disputer was right");
    }

    function testArbiterUpholdsAndBondGoesToTreasury() public {
        (ArcSignalMarketV2_1 market, bytes32 key) = _closedAndRequested("uphold");
        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
        vm.prank(disputer);
        oracle.disputeOutcome(key);
        vm.prank(arbiter);
        oracle.arbitrate(key, YES);
        assertEq(uint256(market.outcome()), uint256(BinaryOutcome.YES));
        assertEq(usdc.balanceOf(treasury), REWARD + BOND, "reward and forfeited bond to treasury");
    }

    function testArbiterCanVoidAsUndetermined() public {
        (ArcSignalMarketV2_1 market, bytes32 key) = _closedAndRequested("undetermined");
        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
        vm.prank(disputer);
        oracle.disputeOutcome(key);
        vm.prank(arbiter);
        oracle.arbitrate(key, UNDETERMINED);
        assertEq(uint256(market.marketState()), uint256(MarketState.VOIDED));
        assertEq(uint256(market.outcome()), uint256(BinaryOutcome.UNDETERMINED));
    }

    function testUnarbitratedDisputeBondIsRecoverableAfterVoid() public {
        (ArcSignalMarketV2_1 market, bytes32 key) = _closedAndRequested("stuck");
        vm.prank(proposer);
        oracle.proposeOutcome(key, YES);
        uint256 before = usdc.balanceOf(disputer);
        vm.prank(disputer);
        oracle.disputeOutcome(key);

        vm.expectRevert(ArcSignalSettlementOracleV2_1.InvalidState.selector);
        oracle.closeVoided(key); // market not voided yet

        vm.warp(market.voidAfter());
        market.voidExpiredMarket();
        oracle.closeVoided(key);
        // V2.1: the bond is held for the arbiter (a late dispute is not a free void), then released.
        assertEq(usdc.balanceOf(disputer), before - BOND, "bond held, not auto-refunded");
        vm.prank(arbiter);
        oracle.releaseHeldBond(key, true);
        assertEq(usdc.balanceOf(disputer), before, "bond returned by the arbiter");
        assertEq(usdc.balanceOf(address(oracle)), 0, "nothing left stuck");
        vm.expectRevert(ArcSignalSettlementOracleV2_1.InvalidState.selector);
        oracle.closeVoided(key);
    }

    function testOnlyOwnerChangesRoles() public {
        vm.expectRevert(ArcSignalSettlementOracleV2_1.Unauthorized.selector);
        oracle.setProposer(alice);
        vm.prank(owner);
        oracle.setProposer(alice);
        assertEq(oracle.proposer(), alice);
    }

    function testFuzzSettleTiming(uint64 elapsed) public {
        elapsed = uint64(bound(elapsed, 0, 3 hours));
        (ArcSignalMarketV2_1 market, bytes32 key) = _closedAndRequested("fuzz");
        vm.prank(proposer);
        oracle.proposeOutcome(key, NO);
        vm.warp(block.timestamp + elapsed);
        if (elapsed < LIVENESS) {
            vm.expectRevert(ArcSignalSettlementOracleV2_1.LivenessNotExpired.selector);
            oracle.settle(key);
        } else {
            oracle.settle(key);
            assertEq(uint256(market.outcome()), uint256(BinaryOutcome.NO));
        }
    }
}

/// Drives random proposal / dispute / arbitration / settle / void actions on one market.
contract SettlementHandlerV2_1 is Test {
    ArcSignalSettlementOracleV2_1 internal oracle;
    ArcSignalMarketV2_1 internal market;
    bytes32 internal key;
    address internal proposer;
    address internal arbiter;
    address internal disputer;
    uint256 public settledCount;
    uint256 public proposedCount;

    constructor(ArcSignalSettlementOracleV2_1 o, ArcSignalMarketV2_1 m, bytes32 k, address p, address a, address d) {
        oracle = o;
        market = m;
        key = k;
        proposer = p;
        arbiter = a;
        disputer = d;
    }

    function _price(uint8 seed) internal pure returns (int256) {
        uint8 s = seed % 3;
        return s == 0 ? int256(1e18) : s == 1 ? int256(0) : int256(5e17);
    }

    function propose(uint8 seed) external {
        int256 price = _price(seed);
        vm.prank(proposer);
        try oracle.proposeOutcome(key, price) { proposedCount++; } catch {}
    }

    function dispute() external {
        vm.prank(disputer);
        try oracle.disputeOutcome(key) {} catch {}
    }

    function arbitrate(uint8 seed) external {
        int256 price = _price(seed);
        vm.prank(arbiter);
        try oracle.arbitrate(key, price) { settledCount++; } catch {}
    }

    function settle() external {
        try oracle.settle(key) { settledCount++; } catch {}
    }

    function warp(uint32 by) external {
        vm.warp(block.timestamp + bound(by, 1, 3 hours));
    }

    function voidMarket() external {
        try market.voidExpiredMarket() {} catch {}
        try oracle.closeVoided(key) {} catch {}
    }
}

contract ArcSignalSettlementOracleV2_1InvariantTest is SettlementFixtureV2_1 {
    SettlementHandlerV2_1 internal handler;
    ArcSignalMarketV2_1 internal market;
    bytes32 internal key;

    function setUp() public {
        _deploy();
        (market, key) = _closedAndRequested("invariant");
        handler = new SettlementHandlerV2_1(oracle, market, key, proposer, arbiter, disputer);
        targetContract(address(handler));
    }

    /// Sanity check: the handler really can propose and settle (so the invariants are meaningful).
    function testHandlerReachesSettlement() public {
        handler.propose(1);
        assertEq(handler.proposedCount(), 1);
        handler.warp(uint32(LIVENESS));
        handler.settle();
        handler.settle();
        assertEq(handler.settledCount(), 1);
        assertEq(uint256(market.marketState()), uint256(MarketState.RESOLVED));
    }

    /// A request settles at most once, and a resolved market keeps the oracle's settled outcome.
    function invariant_settlesAtMostOnce() public view {
        assertLe(handler.settledCount(), 1);
        ArcSignalSettlementOracleV2_1.Request memory r = oracle.getRequest(key);
        if (market.marketState() == MarketState.RESOLVED) {
            assertEq(uint256(r.state), uint256(ArcSignalSettlementOracleV2_1.RequestState.SETTLED));
            int256 expected = market.outcome() == BinaryOutcome.YES ? oracle.YES_PRICE() : oracle.NO_PRICE();
            assertEq(r.settledPrice, expected);
        }
    }

    /// The oracle never holds more than the reward plus one dispute bond, and nothing after closing.
    function invariant_noFundsStuck() public view {
        uint256 held = usdc.balanceOf(address(oracle));
        assertLe(held, REWARD + BOND);
        // V2.1: a settled request may still hold a dispute bond awaiting the arbiter (heldBond), nothing else.
        if (oracle.getRequest(key).state == ArcSignalSettlementOracleV2_1.RequestState.SETTLED) assertEq(held, oracle.heldBond(key));
    }
}
