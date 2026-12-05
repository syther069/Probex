// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {MarketCreationParams, MarketState, BinaryOutcome} from "../../src/contracts/v2_1/ArcSignalTypesV2_1.sol";
import {ArcSignalFactoryV2_1} from "../../src/contracts/v2_1/ArcSignalFactoryV2_1.sol";
import {ArcSignalMarketV2_1} from "../../src/contracts/v2_1/ArcSignalMarketV2_1.sol";
import {OraclePolicyRegistryV2_1} from "../../src/contracts/v2_1/OraclePolicyRegistryV2_1.sol";
import {ArcSignalSettlementOracleV2_1} from "../../src/contracts/v2_1/ArcSignalSettlementOracleV2_1.sol";
import {ArcSignalRouterV2_1} from "../../src/contracts/v2_1/ArcSignalRouterV2_1.sol";
import {DeployArcSignalV2_1} from "../../script/DeployArcSignalV2_1.s.sol";

contract DeployMockUSDCV2_1 is ERC20 {
    constructor() ERC20("Mock USDC", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address a, uint256 amount) external {
        _mint(a, amount);
    }
}

contract DeployArcSignalV2_1Test is Test {
    DeployArcSignalV2_1 internal script;
    DeployMockUSDCV2_1 internal usdc;
    address internal deployer = makeAddr("deployer");
    address internal admin = makeAddr("newAdmin");
    address internal operator = makeAddr("newOperator");
    address internal arbiter = makeAddr("arbiterSafe");
    address internal treasury = makeAddr("newTreasury");

    function setUp() public {
        script = new DeployArcSignalV2_1();
        usdc = new DeployMockUSDCV2_1();
    }

    function _config(address proposer, address arbiter_, bool single)
        internal
        view
        returns (DeployArcSignalV2_1.DeploymentConfig memory c)
    {
        c.deployer = deployer;
        c.protocolAdmin = admin;
        c.marketCreator = operator;
        c.resolutionOperator = operator;
        c.pauseGuardian = admin;
        c.treasury = treasury;
        c.usdc = address(usdc);
        c.settlementProposer = proposer;
        c.settlementArbiter = arbiter_;
        c.allowSingleOperator = single;
        c.maxMarketCollateral = 10_000e6;
        c.maxProtocolCollateral = 100_000e6;
        c.maxInitialLiquidity = 1_000e6;
        c.categoryBaseURI = "https://arc-signal.xyz/categories";
        c.protocolFeeBps = 50;
        c.lpFeeBps = 100;
        c.oracleIdentifier = bytes32("ARCSIGNAL_YES_NO");
        c.minLiveness = 2 hours;
        c.maxLiveness = 7 days;
        c.minBond = 25e6;
        c.rulesHash = keccak256("rules");
        c.rulesURI = "ipfs://arcsignal/oracle/settlement-v2.1";
    }

    function testFreshDeployWiresOracleFactoryRouterAndStartsTwoStepHandoffs() public {
        DeployArcSignalV2_1.Deployed memory d = script.deploy(_config(operator, arbiter, false));
        ArcSignalFactoryV2_1 factory = ArcSignalFactoryV2_1(d.factory);
        ArcSignalSettlementOracleV2_1 oracle = ArcSignalSettlementOracleV2_1(d.oracle);

        assertEq(oracle.factory(), d.factory, "oracle accepts only this factory's markets");
        assertEq(address(ArcSignalRouterV2_1(d.router).factory()), d.factory);
        assertEq(address(ArcSignalRouterV2_1(d.router).usdc()), address(usdc));
        assertEq(oracle.proposer(), operator);
        assertEq(oracle.arbiter(), arbiter);

        // Two-step handoffs are started, not completed: the protocol admin must accept.
        assertEq(oracle.pendingOwner(), admin);
        (address pendingAdmin,) = factory.pendingDefaultAdmin();
        assertEq(pendingAdmin, admin);
        assertTrue(factory.hasRole(factory.MARKET_CREATOR_ROLE(), operator));
        assertTrue(factory.hasRole(factory.RESOLUTION_OPERATOR_ROLE(), operator));
        assertFalse(factory.hasRole(factory.MARKET_CREATOR_ROLE(), deployer), "deployer keeps no operational role");
        assertFalse(
            OraclePolicyRegistryV2_1(d.policies).hasRole(OraclePolicyRegistryV2_1(d.policies).ORACLE_POLICY_ADMIN_ROLE(), deployer)
        );

        vm.prank(admin);
        oracle.acceptOwnership();
        assertEq(oracle.owner(), admin);
        vm.warp(block.timestamp + 2 days + 1);
        vm.prank(admin);
        factory.acceptDefaultAdminTransfer();
        assertTrue(factory.hasRole(factory.DEFAULT_ADMIN_ROLE(), admin));
        assertFalse(factory.hasRole(factory.DEFAULT_ADMIN_ROLE(), deployer));
    }

    function testDeployedStackRunsAMarketToSettlement() public {
        DeployArcSignalV2_1.Deployed memory d = script.deploy(_config(operator, arbiter, false));
        ArcSignalFactoryV2_1 factory = ArcSignalFactoryV2_1(d.factory);
        usdc.mint(operator, 1_000e6);
        uint64 close = uint64(block.timestamp + 1 days);
        vm.startPrank(operator);
        usdc.approve(d.factory, type(uint256).max);
        (address m,) = factory.createMarket(MarketCreationParams({
            marketId: keccak256("btc-60k"), metadataSchemaVersion: 1, categoryId: 1, categoryVersion: 1,
            oraclePolicyId: 1, oraclePolicyVersion: 1, closeTime: close, liveness: 2 hours,
            voidAfter: close + 2 hours + 48 hours + 1 hours, proposerBond: 25e6, oracleReward: 0,
            termsHash: keccak256("terms"), resolutionSourceHash: keccak256("src"),
            ancillaryData: abi.encode("Will BTC be at or above $60,000?"), metadataURI: "ipfs://m", thesisPredictsYes: true,
            initialLiquidity: 100e6, tradingCutoff: 15 minutes
        }));
        vm.stopPrank();
        ArcSignalMarketV2_1 market = ArcSignalMarketV2_1(m);
        vm.warp(close);
        bytes32 key = market.requestResolution();
        vm.prank(operator);
        ArcSignalSettlementOracleV2_1(d.oracle).proposeOutcome(key, 1e18);
        vm.warp(block.timestamp + 2 hours);
        market.settleResolution();
        assertEq(uint256(market.marketState()), uint256(MarketState.RESOLVED));
        assertEq(uint256(market.outcome()), uint256(BinaryOutcome.YES));
    }

    function testRefusesCompromisedWallets() public {
        DeployArcSignalV2_1.DeploymentConfig memory c = _config(operator, arbiter, false);
        c.deployer = 0x93c55fDC841835fB61b944C6970f334AD4A2A5d6;
        vm.expectRevert(bytes("deployer wallet is compromised"));
        script.deploy(c);

        c = _config(operator, arbiter, false);
        c.settlementArbiter = 0xA53Ad24909d9E5f4eE015b90EAA0fbA5C0B9A9a5;
        vm.expectRevert(bytes("settlement arbiter wallet is compromised"));
        script.deploy(c);
    }

    function testSeparationUnlessSingleOperatorIsExplicit() public {
        vm.expectRevert(bytes("proposer and arbiter must differ"));
        script.deploy(_config(operator, operator, false));
        DeployArcSignalV2_1.Deployed memory d = script.deploy(_config(operator, operator, true));
        assertEq(ArcSignalSettlementOracleV2_1(d.oracle).arbiter(), operator);
    }

    function testMainnetRefusesSingleOperatorAndShortLiveness() public {
        vm.chainId(5042);
        vm.expectRevert(bytes("mainnet requires separate proposer and arbiter"));
        script.deploy(_config(operator, operator, true));

        DeployArcSignalV2_1.DeploymentConfig memory c = _config(operator, arbiter, false);
        c.minLiveness = 1 hours;
        vm.etch(admin, hex"00");
        vm.etch(arbiter, hex"00");
        vm.expectRevert(bytes("mainnet minimum liveness is 2 hours"));
        script.deploy(c);
    }

    // Review I5: the admin must be a real, separate holder.
    function testRefusesZeroOrSharedAdmin() public {
        DeployArcSignalV2_1.DeploymentConfig memory c = _config(operator, arbiter, false);
        c.protocolAdmin = address(0);
        vm.expectRevert(bytes("protocol admin required"));
        script.deploy(c);

        c = _config(operator, arbiter, false);
        c.protocolAdmin = deployer;
        vm.expectRevert(bytes("admin must not be the deployer"));
        script.deploy(c);

        c = _config(operator, arbiter, false);
        c.protocolAdmin = operator;
        vm.expectRevert(bytes("admin must differ from the operators and the arbiter"));
        script.deploy(c);

        c = _config(operator, arbiter, false);
        c.protocolAdmin = arbiter;
        vm.expectRevert(bytes("admin must differ from the operators and the arbiter"));
        script.deploy(c);
    }

    function testMainnetAdminAndArbiterMustBeContracts() public {
        vm.chainId(5042);
        vm.expectRevert(bytes("mainnet admin must be a contract (Safe)"));
        script.deploy(_config(operator, arbiter, false));

        vm.etch(admin, hex"00");
        vm.expectRevert(bytes("mainnet arbiter must be a contract (Safe)"));
        script.deploy(_config(operator, arbiter, false));

        vm.etch(arbiter, hex"00");
        script.deploy(_config(operator, arbiter, false));
    }
}
