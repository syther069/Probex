// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {
    MarketCreationParams,
    MarketState,
    BinaryOutcome,
    OraclePolicyVersionData
} from "../../src/contracts/v3/ProbexTypesV3.sol";
import {ProbexFactoryV3} from "../../src/contracts/v3/ProbexFactoryV3.sol";
import {ProbexMarketV3} from "../../src/contracts/v3/ProbexMarketV3.sol";
import {ProbexMarketDeployerV3} from "../../src/contracts/v3/ProbexMarketDeployerV3.sol";
import {ProbexPredictionMarketAMMDeployerV3} from "../../src/contracts/v3/ProbexPredictionMarketAMMDeployerV3.sol";
import {ProbexCategoryRegistryV3} from "../../src/contracts/v3/ProbexCategoryRegistryV3.sol";
import {ProbexOraclePolicyRegistryV3} from "../../src/contracts/v3/ProbexOraclePolicyRegistryV3.sol";
import {ProbexProtocolFeeControllerV3} from "../../src/contracts/v3/ProbexProtocolFeeControllerV3.sol";
import {ProbexSettlementOracleV3} from "../../src/contracts/v3/ProbexSettlementOracleV3.sol";
import {ProbexRouterV3} from "../../src/contracts/v3/ProbexRouterV3.sol";
import {DeployProbexV3} from "../../script/DeployProbexV3.s.sol";

contract DeployMockUSDCV3 is ERC20 {
    constructor() ERC20("Mock USDC", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address a, uint256 amount) external {
        _mint(a, amount);
    }
}

/// Same storage layout as a Safe proxy for what the deploy script reads: the singleton in slot 0.
/// Stands in for the Safe v1.4.1 singleton: deployed at the SafeL2 address and reached through the real Safe proxy
/// runtime, so a test Safe has the same code hash as one on Arc. Slot 0 is the singleton slot, as in Safe.
contract MockSafeV3 {
    address internal singleton;
    address[] internal owners;
    uint256 internal threshold;
    address internal module;

    function setup(address[] memory owners_, uint256 threshold_) external {
        owners = owners_;
        threshold = threshold_;
    }

    function getOwners() external view returns (address[] memory) {
        return owners;
    }

    function getThreshold() external view returns (uint256) {
        return threshold;
    }

    function enableModule(address module_) external {
        module = module_;
    }

    /// Safe 1.4.1 shape: the modules after `start` (the sentinel 0x1 for the first page) and the next cursor.
    function getModulesPaginated(address, uint256) external view returns (address[] memory array, address next) {
        array = new address[](module == address(0) ? 0 : 1);
        if (module != address(0)) array[0] = module;
        next = address(0x1);
    }
}

/// Not a Safe proxy, but it stores a Safe singleton address in slot 0 and answers like a Safe (address poisoning).
contract LookalikeSafeV3 is MockSafeV3 {
    constructor(address singleton_, address[] memory owners_, uint256 threshold_) {
        singleton = singleton_;
        owners = owners_;
        threshold = threshold_;
    }
}

contract DeployProbexV3Test is Test {
    address internal constant ARC_USDC = 0x3600000000000000000000000000000000000000;
    address internal constant SAFE_L2_141 = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;
    address internal constant COMPROMISED_A = 0x93c55fDC841835fB61b944C6970f334AD4A2A5d6;
    address internal constant COMPROMISED_B = 0xA53Ad24909d9E5f4eE015b90EAA0fbA5C0B9A9a5;
    address internal constant TESTNET_ARBITER = 0x6a9daC65A1F05B766D448360EaE885F76391FC8c;
    address internal constant TESTNET_OPERATOR = 0x4c38dC03c3A7cc731e45F3d1AE52FA78095541fb;
    address internal constant TESTNET_ADMIN = 0xB54F8B18c26807411B064Ea336393EdF96013cCc;
    address internal constant TESTNET_DEPLOYER = 0x0D7B555b919218430307a0Da2462EC2519D0b16f;

    DeployProbexV3 internal script;
    DeployMockUSDCV3 internal usdc;
    address internal deployer = makeAddr("deployer");
    address internal admin = makeAddr("adminSafe");
    address internal creator = makeAddr("creator");
    address internal operator = makeAddr("operator");
    address internal proposer = makeAddr("proposer");
    address internal pauser = makeAddr("pauser");
    address internal arbiter = makeAddr("arbiterSafe");
    address internal treasury = makeAddr("treasurySafe");

    function setUp() public {
        script = new DeployProbexV3();
        usdc = new DeployMockUSDCV3();
    }

    function _config() internal view returns (DeployProbexV3.DeploymentConfig memory c) {
        c.deployer = deployer;
        c.protocolAdmin = admin;
        c.marketCreator = creator;
        c.resolutionOperator = operator;
        c.pauseGuardian = pauser;
        c.treasury = treasury;
        c.usdc = address(usdc);
        c.settlementProposer = proposer;
        c.settlementArbiter = arbiter;
        c.hardMaxMarketCollateral = 50_000e6;
        c.hardMaxProtocolCollateral = 500_000e6;
        c.hardMaxInitialLiquidity = 5_000e6;
        c.maxMarketCollateral = 1_000e6;
        c.maxProtocolCollateral = 10_000e6;
        c.maxInitialLiquidity = 500e6;
        c.categoryBaseURI = "https://arc-signal.xyz/categories";
        c.protocolFeeBps = 50;
        c.lpFeeBps = 100;
        c.oracleIdentifier = bytes32("PROBEX_YES_NO");
        c.minLiveness = 24 hours;
        c.maxLiveness = 7 days;
        c.minBond = 25e6;
        c.rulesHash = keccak256("rules");
        c.rulesURI = "https://arc-signal.xyz/oracle-rules.json";
        c.eventRulesHash = keccak256("event rules");
        c.eventRulesURI = "https://arc-signal.xyz/oracle-rules-event.json";
    }

    function _owners(address a, address b, address c3) internal pure returns (address[] memory owners) {
        owners = new address[](3);
        owners[0] = a;
        owners[1] = b;
        owners[2] = c3;
    }

    /// Runtime code of a Safe v1.4.1 proxy made by the canonical SafeProxyFactory, read from Arc mainnet (2026-12-22).
    bytes internal constant SAFE_PROXY_141_RUNTIME =
        hex"608060405273ffffffffffffffffffffffffffffffffffffffff600054167fa619486e0000000000000000000000000000000000000000000000000000000060003514156050578060005260206000f35b3660008037600080366000845af43d6000803e60008114156070573d6000fd5b3d6000f3fea264697066735822122003d1488ee65e08fa41e58e888a9865554c535f2c77126a82cb4c0f917f31441364736f6c63430007060033";
    uint256 internal safeCount;

    function _safe(address[] memory owners, uint256 threshold) internal returns (address) {
        return _proxy(SAFE_L2_141, owners, threshold);
    }

    /// A Safe proxy with the real runtime code whose singleton slot points at `singleton`.
    function _proxy(address singleton, address[] memory owners, uint256 threshold) internal returns (address safe) {
        if (SAFE_L2_141.code.length == 0) deployCodeTo("DeployProbexV3.t.sol:MockSafeV3", SAFE_L2_141);
        safe = address(uint160(uint256(keccak256(abi.encode("probex-test-safe", ++safeCount)))));
        vm.etch(safe, SAFE_PROXY_141_RUNTIME);
        vm.store(safe, bytes32(0), bytes32(uint256(uint160(SAFE_L2_141))));
        MockSafeV3(safe).setup(owners, threshold);
        vm.store(safe, bytes32(0), bytes32(uint256(uint160(singleton))));
    }

    /// A mainnet config whose admin, arbiter and treasury are 2-of-3 Safes with separate signers, on chain 5042
    /// with the Arc USDC predeploy in place.
    function _mainnetConfig() internal returns (DeployProbexV3.DeploymentConfig memory c) {
        vm.chainId(5042);
        deployCodeTo("DeployProbexV3.t.sol:DeployMockUSDCV3", ARC_USDC);
        c = _config();
        c.usdc = ARC_USDC;
        c.protocolAdmin = _safe(_owners(makeAddr("ledger-1"), makeAddr("ledger-2"), makeAddr("phone-1")), 2);
        c.settlementArbiter = _safe(_owners(makeAddr("ledger-3"), makeAddr("ledger-4"), makeAddr("phone-2")), 2);
        c.treasury = c.protocolAdmin;
        c.pauseGuardian = c.protocolAdmin;
        c.hardMaxMarketCollateral = 5_000e6;
        c.hardMaxProtocolCollateral = 50_000e6;
        c.hardMaxInitialLiquidity = 500e6;
        c.maxInitialLiquidity = 100e6;
    }

    // ---- wiring and handoff -------------------------------------------------------------------------------

    function testDeploysWiresTheStackAndStartsTwoStepHandoffs() public {
        DeployProbexV3.Deployed memory d = script.deploy(_config());
        ProbexFactoryV3 factory = ProbexFactoryV3(d.factory);
        ProbexSettlementOracleV3 oracle = ProbexSettlementOracleV3(d.oracle);

        assertEq(oracle.factory(), d.factory, "oracle accepts only this factory's markets");
        assertEq(oracle.proposer(), proposer);
        assertEq(oracle.arbiter(), arbiter);
        assertEq(oracle.treasury(), treasury);
        assertEq(address(ProbexRouterV3(d.router).factory()), d.factory);
        assertEq(address(ProbexRouterV3(d.router).usdc()), address(usdc));
        assertEq(ProbexMarketDeployerV3(d.marketDeployer).factory(), d.factory);
        assertEq(ProbexPredictionMarketAMMDeployerV3(d.ammDeployer).factory(), d.factory);
        assertEq(ProbexMarketDeployerV3(d.marketDeployer).owner(), address(0), "market deployer cannot be rebound");
        assertEq(
            ProbexPredictionMarketAMMDeployerV3(d.ammDeployer).owner(), address(0), "AMM deployer cannot be rebound"
        );

        // Two-step handoffs are offered, not completed: the admin Safe accepts.
        assertEq(oracle.pendingOwner(), admin);
        _assertPendingAdmin(address(factory));
        _assertPendingAdmin(d.categories);
        _assertPendingAdmin(d.policies);
        _assertPendingAdmin(d.fees);

        assertTrue(factory.hasRole(factory.MARKET_CREATOR_ROLE(), creator));
        assertTrue(factory.hasRole(factory.RESOLUTION_OPERATOR_ROLE(), operator));
        assertTrue(factory.hasRole(factory.PAUSER_ROLE(), pauser));
    }

    function _assertPendingAdmin(address target) internal view {
        (address pendingAdmin,) = ProbexFactoryV3(target).pendingDefaultAdmin();
        assertEq(pendingAdmin, admin);
    }

    function testDeployerKeepsNoRoleOnceTheAdminAccepts() public {
        DeployProbexV3.Deployed memory d = script.deploy(_config());
        ProbexFactoryV3 factory = ProbexFactoryV3(d.factory);
        ProbexOraclePolicyRegistryV3 policies = ProbexOraclePolicyRegistryV3(d.policies);
        ProbexCategoryRegistryV3 categories = ProbexCategoryRegistryV3(d.categories);
        ProbexProtocolFeeControllerV3 fees = ProbexProtocolFeeControllerV3(d.fees);

        assertFalse(factory.hasRole(factory.MARKET_CREATOR_ROLE(), deployer));
        assertFalse(factory.hasRole(factory.RESOLUTION_OPERATOR_ROLE(), deployer));
        assertFalse(factory.hasRole(factory.PAUSER_ROLE(), deployer));
        assertFalse(policies.hasRole(policies.ORACLE_POLICY_ADMIN_ROLE(), deployer));
        assertFalse(categories.hasRole(categories.CATEGORY_ADMIN_ROLE(), deployer));
        assertFalse(fees.hasRole(fees.FEE_ADMIN_ROLE(), deployer));

        vm.prank(admin);
        ProbexSettlementOracleV3(d.oracle).acceptOwnership();
        vm.warp(block.timestamp + 2 days + 1);
        address[4] memory targets = [d.factory, d.categories, d.policies, d.fees];
        for (uint256 i; i < targets.length; ++i) {
            vm.prank(admin);
            ProbexFactoryV3(targets[i]).acceptDefaultAdminTransfer();
            assertTrue(ProbexFactoryV3(targets[i]).hasRole(bytes32(0), admin));
            assertFalse(ProbexFactoryV3(targets[i]).hasRole(bytes32(0), deployer), "deployer lost the admin role");
        }
        assertEq(ProbexSettlementOracleV3(d.oracle).owner(), admin);
    }

    // ---- caps (C4): hard limits are permanent, launch caps start lower ---------------------------------------

    function testDeploysWithHardCapsAndLowersToLaunchCaps() public {
        DeployProbexV3.Deployed memory d = script.deploy(_config());
        ProbexFactoryV3 factory = ProbexFactoryV3(d.factory);
        assertEq(factory.hardMaxMarketCollateral(), 50_000e6);
        assertEq(factory.hardMaxProtocolCollateral(), 500_000e6);
        assertEq(factory.hardMaxInitialLiquidity(), 5_000e6);
        assertEq(factory.maxMarketCollateral(), 1_000e6);
        assertEq(factory.maxProtocolCollateral(), 10_000e6);
        assertEq(factory.maxInitialLiquidity(), 500e6);
    }

    function testLaunchCapsEqualToTheHardCapsNeedNoLowering() public {
        DeployProbexV3.DeploymentConfig memory c = _config();
        c.maxMarketCollateral = c.hardMaxMarketCollateral;
        c.maxProtocolCollateral = c.hardMaxProtocolCollateral;
        c.maxInitialLiquidity = c.hardMaxInitialLiquidity;
        DeployProbexV3.Deployed memory d = script.deploy(c);
        assertEq(ProbexFactoryV3(d.factory).maxMarketCollateral(), 50_000e6);
    }

    function testRefusesLaunchCapsAboveTheHardCaps() public {
        DeployProbexV3.DeploymentConfig memory c = _config();
        c.maxInitialLiquidity = c.hardMaxInitialLiquidity + 1;
        vm.expectRevert(bytes("launch caps must not exceed the hard caps"));
        script.deploy(c);
    }

    // ---- policies and a full market ------------------------------------------------------------------------

    function testRegistersCryptoAndEventOraclePolicies() public {
        DeployProbexV3.Deployed memory d = script.deploy(_config());
        ProbexOraclePolicyRegistryV3 policies = ProbexOraclePolicyRegistryV3(d.policies);
        OraclePolicyVersionData memory crypto = policies.getVersion(1, 1);
        OraclePolicyVersionData memory eventPolicy = policies.getVersion(2, 1);
        assertTrue(policies.isActive(1, 1));
        assertTrue(policies.isActive(2, 1));
        assertEq(crypto.minLiveness, 24 hours);
        assertEq(uint256(crypto.minBond), 25e6);
        assertEq(eventPolicy.oracle, d.oracle);
        assertEq(eventPolicy.minLiveness, 24 hours);
        assertEq(uint256(eventPolicy.minBond), 50e6);
        assertEq(eventPolicy.rulesHash, keccak256("event rules"));
    }

    function testRefusesMaxLivenessBelowTheEventPolicy() public {
        DeployProbexV3.DeploymentConfig memory c = _config();
        c.maxLiveness = 12 hours;
        vm.expectRevert(bytes("max liveness must allow the 24 hour event policy"));
        script.deploy(c);
    }

    function testDeployedStackRunsAMarketToSettlement() public {
        DeployProbexV3.Deployed memory d = script.deploy(_config());
        usdc.mint(creator, 1_000e6);
        uint64 close = uint64(block.timestamp + 1 days);
        vm.startPrank(creator);
        usdc.approve(d.factory, type(uint256).max);
        (address m,) = ProbexFactoryV3(d.factory)
            .createMarket(
                MarketCreationParams({
                marketId: keccak256("btc-60k"),
                metadataSchemaVersion: 1,
                categoryId: 1,
                categoryVersion: 1,
                oraclePolicyId: 1,
                oraclePolicyVersion: 1,
                closeTime: close,
                liveness: 24 hours,
                voidAfter: close + 24 hours + 48 hours + 1 hours,
                proposerBond: 25e6,
                oracleReward: 0,
                termsHash: keccak256("terms"),
                resolutionSourceHash: keccak256("src"),
                ancillaryData: abi.encode("Will BTC be at or above $60,000?"),
                metadataURI: "ipfs://m",
                thesisPredictsYes: true,
                initialLiquidity: 100e6,
                tradingCutoff: 15 minutes,
                allowsEarlyClose: false
            })
            );
        vm.stopPrank();
        ProbexMarketV3 market = ProbexMarketV3(m);
        vm.warp(close);
        bytes32 key = market.requestResolution();
        vm.prank(proposer);
        ProbexSettlementOracleV3(d.oracle).proposeOutcome(key, 1e18);
        vm.warp(block.timestamp + 24 hours);
        market.settleResolution();
        assertEq(uint256(market.marketState()), uint256(MarketState.RESOLVED));
        assertEq(uint256(market.outcome()), uint256(BinaryOutcome.YES));
    }

    // ---- wallet refusals on every network --------------------------------------------------------------------

    function testRefusesCompromisedWalletsInEveryRole() public {
        for (uint256 role; role < 8; ++role) {
            for (uint256 k; k < 2; ++k) {
                DeployProbexV3.DeploymentConfig memory c = _config();
                _setRole(c, role, k == 0 ? COMPROMISED_A : COMPROMISED_B);
                vm.expectRevert(bytes("compromised wallet in a role"));
                script.deploy(c);
            }
        }
    }

    function _setRole(DeployProbexV3.DeploymentConfig memory c, uint256 role, address a) internal pure {
        if (role == 0) c.deployer = a;
        else if (role == 1) c.protocolAdmin = a;
        else if (role == 2) c.marketCreator = a;
        else if (role == 3) c.resolutionOperator = a;
        else if (role == 4) c.pauseGuardian = a;
        else if (role == 5) c.treasury = a;
        else if (role == 6) c.settlementProposer = a;
        else c.settlementArbiter = a;
    }

    function testDeployerMayHoldNoRole() public {
        for (uint256 role = 1; role < 8; ++role) {
            DeployProbexV3.DeploymentConfig memory c = _config();
            _setRole(c, role, deployer);
            vm.expectRevert(bytes("deployer must hold no role"));
            script.deploy(c);
        }
    }

    function testAdminMustBeSeparate() public {
        DeployProbexV3.DeploymentConfig memory c = _config();
        c.protocolAdmin = address(0);
        vm.expectRevert(bytes("protocol admin required"));
        script.deploy(c);

        c = _config();
        c.protocolAdmin = operator;
        vm.expectRevert(bytes("admin must differ from the operators and the arbiter"));
        script.deploy(c);

        c = _config();
        c.protocolAdmin = arbiter;
        vm.expectRevert(bytes("admin must differ from the operators and the arbiter"));
        script.deploy(c);
    }

    function testProposerAndArbiterDifferUnlessSingleOperatorIsExplicitOnTestnet() public {
        DeployProbexV3.DeploymentConfig memory c = _config();
        c.settlementArbiter = proposer;
        vm.expectRevert(bytes("proposer and arbiter must differ"));
        script.deploy(c);
        c.allowSingleOperator = true;
        DeployProbexV3.Deployed memory d = script.deploy(c);
        assertEq(ProbexSettlementOracleV3(d.oracle).arbiter(), proposer);
    }

    // ---- Arc networks ----------------------------------------------------------------------------------------

    function testArcNetworksRequireTheUsdcPredeploy() public {
        vm.chainId(5042002);
        vm.expectRevert(bytes("collateral must be Arc USDC"));
        script.deploy(_config());

        deployCodeTo("DeployProbexV3.t.sol:DeployMockUSDCV3", ARC_USDC);
        DeployProbexV3.DeploymentConfig memory c = _config();
        c.usdc = ARC_USDC;
        DeployProbexV3.Deployed memory d = script.deploy(c);
        assertEq(address(ProbexRouterV3(d.router).usdc()), ARC_USDC);
    }

    function testTestnetAcceptsTheTestnetWallets() public {
        vm.chainId(5042002);
        deployCodeTo("DeployProbexV3.t.sol:DeployMockUSDCV3", ARC_USDC);
        DeployProbexV3.DeploymentConfig memory c = _config();
        c.usdc = ARC_USDC;
        c.deployer = TESTNET_DEPLOYER;
        c.protocolAdmin = TESTNET_ADMIN;
        c.settlementArbiter = TESTNET_ARBITER;
        c.pauseGuardian = TESTNET_ARBITER;
        c.treasury = TESTNET_ARBITER;
        c.settlementProposer = TESTNET_OPERATOR;
        script.deploy(c);
    }

    // ---- mainnet -------------------------------------------------------------------------------------------

    function testMainnetDeploysWithSafes() public {
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        DeployProbexV3.Deployed memory d = script.deploy(c);
        assertEq(ProbexSettlementOracleV3(d.oracle).pendingOwner(), c.protocolAdmin);
        assertEq(ProbexSettlementOracleV3(d.oracle).arbiter(), c.settlementArbiter);
    }

    function testMainnetRefusesTestnetWalletsInEveryRole() public {
        address[4] memory old = [TESTNET_ARBITER, TESTNET_OPERATOR, TESTNET_ADMIN, TESTNET_DEPLOYER];
        uint256[5] memory hotRoles = [uint256(0), 2, 3, 4, 6];
        for (uint256 i; i < old.length; ++i) {
            for (uint256 j; j < hotRoles.length; ++j) {
                DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
                _setRole(c, hotRoles[j], old[i]);
                vm.expectRevert(bytes("mainnet refuses wallets used on testnet"));
                script.deploy(c);
            }
        }
    }

    function testMainnetRefusesATestnetWalletAsSafe() public {
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        c.treasury = TESTNET_ARBITER;
        vm.expectRevert(bytes("mainnet refuses wallets used on testnet"));
        script.deploy(c);
    }

    function testMainnetAdminArbiterAndTreasuryMustBeSafes() public {
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        c.protocolAdmin = makeAddr("eoaAdmin");
        vm.expectRevert(bytes("mainnet admin must be a Safe"));
        script.deploy(c);

        c = _mainnetConfig();
        c.settlementArbiter = makeAddr("eoaArbiter");
        vm.expectRevert(bytes("mainnet arbiter must be a Safe"));
        script.deploy(c);

        c = _mainnetConfig();
        c.treasury = makeAddr("eoaTreasury");
        vm.expectRevert(bytes("mainnet treasury must be a Safe"));
        script.deploy(c);
    }

    function testMainnetRefusesContractsThatAreNotSafe141Proxies() public {
        // Any contract used to pass the old code-length check: USDC itself, or a lookalike on another singleton.
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        c.settlementArbiter = ARC_USDC;
        vm.expectRevert(bytes("mainnet arbiter must be a Safe"));
        script.deploy(c);

        c = _mainnetConfig();
        c.protocolAdmin = _proxy(makeAddr("other"), _owners(makeAddr("a"), makeAddr("b"), makeAddr("c")), 2);
        c.treasury = c.protocolAdmin;
        c.pauseGuardian = c.protocolAdmin;
        vm.expectRevert(bytes("mainnet admin must be a Safe"));
        script.deploy(c);
    }

    /// A look-alike at a poisoned address: it stores the SafeL2 singleton in slot 0 but is not a Safe proxy.
    function testTestSafesUseTheRealProxyCode() public view {
        assertEq(keccak256(SAFE_PROXY_141_RUNTIME), script.SAFE_PROXY_141_CODEHASH());
    }

    function testMainnetRefusesALookalikeThatStoresTheSafeSingleton() public {
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        c.settlementArbiter =
            address(new LookalikeSafeV3(SAFE_L2_141, _owners(makeAddr("a"), makeAddr("b"), makeAddr("c")), 2));
        vm.expectRevert(bytes("mainnet arbiter must be a Safe"));
        script.deploy(c);
    }

    /// Runtime code of a Safe v1.5.0 proxy made by the canonical SafeProxyFactory on Arc mainnet (2026-12-25).
    bytes internal constant SAFE_PROXY_150_RUNTIME =
        hex"608060405260005463a619486e60003560e01c14156024578060601b606c5260206060f35b3660008037600080366000845af43d6000803e806040573d6000fd5b3d6000f3fea2646970667358221220e61834ebd2d8cd909d362bf67c47ef58fd665df38e6dd036ce65611101d072e964736f6c63430007060033";

    /// The Safe app makes 1.5.0 Safes on Arc unless another version is chosen.
    function testMainnetAcceptsSafe150() public {
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        assertEq(keccak256(SAFE_PROXY_150_RUNTIME), script.SAFE_PROXY_150_CODEHASH());
        vm.etch(c.protocolAdmin, SAFE_PROXY_150_RUNTIME);
        vm.expectRevert(bytes("mainnet admin must be a Safe"));
        script.deploy(c); // 1.5.0 proxy code with a 1.4.1 singleton is neither
        vm.etch(0xEdd160fEBBD92E350D4D398fb636302fccd67C7e, SAFE_L2_141.code);
        vm.store(c.protocolAdmin, bytes32(0), bytes32(uint256(uint160(0xEdd160fEBBD92E350D4D398fb636302fccd67C7e))));
        script.deploy(c);
    }

    function testMainnetSafesNeedTwoSeparateSigners() public {
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        c.settlementArbiter = _safe(_owners(makeAddr("x"), makeAddr("y"), makeAddr("z")), 1);
        vm.expectRevert(bytes("mainnet arbiter Safe needs at least 2 of its signers"));
        script.deploy(c);

        c = _mainnetConfig();
        c.settlementArbiter = _safe(_owners(makeAddr("x"), proposer, makeAddr("z")), 2);
        vm.expectRevert(bytes("mainnet arbiter Safe signer must be a separate key"));
        script.deploy(c);

        c = _mainnetConfig();
        c.protocolAdmin = _safe(_owners(makeAddr("x"), TESTNET_ADMIN, makeAddr("z")), 2);
        c.treasury = c.protocolAdmin;
        c.pauseGuardian = c.protocolAdmin;
        vm.expectRevert(bytes("mainnet refuses wallets used on testnet"));
        script.deploy(c);

        c = _mainnetConfig();
        c.protocolAdmin = _safe(_owners(makeAddr("x"), COMPROMISED_A, makeAddr("z")), 2);
        c.treasury = c.protocolAdmin;
        c.pauseGuardian = c.protocolAdmin;
        vm.expectRevert(bytes("compromised wallet in a role"));
        script.deploy(c);
    }

    /// A Safe module executes transactions with no signatures, so it would undo the threshold check.
    function testMainnetSafesMayHaveNoModules() public {
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        MockSafeV3(c.settlementArbiter).enableModule(makeAddr("module"));
        vm.expectRevert(bytes("mainnet arbiter Safe must have no modules"));
        script.deploy(c);
    }

    /// A hot pauser wallet must not also sign for a Safe; a Safe as pauser (the admin Safe) may sign for another.
    function testMainnetHotPauserIsNotASafeSigner() public {
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        c.pauseGuardian = makeAddr("pause-hot");
        c.settlementArbiter = _safe(_owners(makeAddr("x"), c.pauseGuardian, makeAddr("z")), 2);
        vm.expectRevert(bytes("mainnet arbiter Safe signer must be a separate key"));
        script.deploy(c);

        c = _mainnetConfig();
        c.settlementArbiter = _safe(_owners(c.protocolAdmin, makeAddr("y"), makeAddr("z")), 2);
        script.deploy(c);
    }

    function testMainnetHotWalletsAreSeparate() public {
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        c.resolutionOperator = c.marketCreator;
        vm.expectRevert(bytes("mainnet creator, operator and proposer must be separate wallets"));
        script.deploy(c);

        c = _mainnetConfig();
        c.settlementProposer = c.resolutionOperator;
        vm.expectRevert(bytes("mainnet creator, operator and proposer must be separate wallets"));
        script.deploy(c);
    }

    function testMainnetRefusesSingleOperatorAndShortLiveness() public {
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        c.allowSingleOperator = true;
        vm.expectRevert(bytes("ALLOW_SINGLE_OPERATOR is testnet only"));
        script.deploy(c);

        c = _mainnetConfig();
        c.minLiveness = 2 hours - 1;
        vm.expectRevert(bytes("mainnet minimum liveness is 2 hours"));
        script.deploy(c);
    }

    function testMainnetPauserIsNotAHotOperatorKey() public {
        for (uint256 role = 2; role < 7; ++role) {
            if (role == 4 || role == 5) continue;
            DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
            c.pauseGuardian = role == 2 ? c.marketCreator : role == 3 ? c.resolutionOperator : c.settlementProposer;
            vm.expectRevert(bytes("mainnet pause guardian must be separate from the hot wallets"));
            script.deploy(c);
        }
    }

    function testMainnetRefusesHardCapsWithExtraZeros() public {
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        c.hardMaxMarketCollateral = 10_001e6;
        vm.expectRevert(bytes("mainnet hard caps are more than 10 times the launch caps"));
        script.deploy(c);

        c = _mainnetConfig();
        c.hardMaxProtocolCollateral = 500_000e6;
        vm.expectRevert(bytes("mainnet hard caps are more than 10 times the launch caps"));
        script.deploy(c);

        c = _mainnetConfig();
        c.hardMaxInitialLiquidity = 1_001e6;
        vm.expectRevert(bytes("mainnet hard caps are more than 10 times the launch caps"));
        script.deploy(c);
    }

    function testMainnetRefusesABondInTheWrongUnits() public {
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        c.minBond = 25;
        vm.expectRevert(bytes("mainnet minimum bond must be 1 to 100 USDC"));
        script.deploy(c);
        c.minBond = 25e18;
        vm.expectRevert(bytes("mainnet minimum bond must be 1 to 100 USDC"));
        script.deploy(c);
    }

    function testRefusesFeesThatDoNotFit() public {
        DeployProbexV3.DeploymentConfig memory c = _config();
        c.lpFeeBps = 5_000;
        vm.expectRevert();
        script.deploy(c);
    }

    // ---- reading a deployment back ---------------------------------------------------------------------------

    function testCheckFollowsTheHandoff() public {
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        DeployProbexV3.Deployed memory d = script.deploy(c);
        assertFalse(script.checkDeployment(c, d), "admin transfers are still open");

        vm.warp(block.timestamp + 2 days + 1);
        vm.startPrank(c.protocolAdmin);
        ProbexSettlementOracleV3(d.oracle).acceptOwnership();
        ProbexFactoryV3(d.factory).acceptDefaultAdminTransfer();
        ProbexCategoryRegistryV3(d.categories).acceptDefaultAdminTransfer();
        ProbexOraclePolicyRegistryV3(d.policies).acceptDefaultAdminTransfer();
        assertFalse(script.checkDeployment(c, d), "one transfer is still open");
        ProbexProtocolFeeControllerV3(d.fees).acceptDefaultAdminTransfer();
        vm.stopPrank();
        assertTrue(script.checkDeployment(c, d), "handoff done");
    }

    function testCheckRefusesAnotherAdminOwnerOrExtraRole() public {
        DeployProbexV3.DeploymentConfig memory c = _mainnetConfig();
        DeployProbexV3.Deployed memory d = script.deploy(c);
        uint256 clean = vm.snapshotState();

        vm.prank(c.deployer);
        ProbexSettlementOracleV3(d.oracle).transferOwnership(makeAddr("other"));
        vm.expectRevert(bytes("verify: oracle owner offer"));
        script.checkDeployment(c, d);

        vm.revertToState(clean);
        vm.prank(c.deployer);
        ProbexFactoryV3(d.factory).beginDefaultAdminTransfer(makeAddr("other"));
        vm.expectRevert(bytes("verify: admin offer"));
        script.checkDeployment(c, d);

        vm.revertToState(clean);
        bytes32 role = ProbexFactoryV3(d.factory).MARKET_CREATOR_ROLE();
        vm.prank(c.deployer);
        ProbexFactoryV3(d.factory).grantRole(role, c.resolutionOperator);
        vm.expectRevert(bytes("verify: a wallet holds a role that is not its own"));
        script.checkDeployment(c, d);
    }

    // ---- run() and the manifest ----------------------------------------------------------------------------

    function testManifestPathIsTheRealOneOnlyOnBroadcast() public view {
        assertEq(script.manifestPath(5042, true), "deployments/arc-5042-v3.json");
        assertEq(script.manifestPath(5042, false), "deployments/dry-run/arc-5042-v3.json");
        assertEq(script.manifestPath(5042002, false), "deployments/dry-run/arc-5042002-v3.json");
    }

    function _setRunEnv(uint256 chainId) internal {
        vm.setEnv("EXPECTED_CHAIN_ID", vm.toString(chainId));
        vm.setEnv("DEPLOYER_ADDRESS", vm.toString(deployer));
        vm.setEnv("PROTOCOL_ADMIN", vm.toString(admin));
        vm.setEnv("MARKET_CREATOR", vm.toString(creator));
        vm.setEnv("RESOLUTION_OPERATOR", vm.toString(operator));
        vm.setEnv("PAUSE_GUARDIAN", vm.toString(pauser));
        vm.setEnv("PROTOCOL_TREASURY", vm.toString(treasury));
        vm.setEnv("USDC_ADDRESS", vm.toString(ARC_USDC));
        vm.setEnv("SETTLEMENT_PROPOSER", vm.toString(proposer));
        vm.setEnv("SETTLEMENT_ARBITER", vm.toString(arbiter));
        vm.setEnv("ALLOW_SINGLE_OPERATOR", "false");
        vm.setEnv("HARD_MAX_MARKET_COLLATERAL", "50000000000");
        vm.setEnv("HARD_MAX_PROTOCOL_COLLATERAL", "500000000000");
        vm.setEnv("HARD_MAX_INITIAL_LIQUIDITY", "5000000000");
        vm.setEnv("MAX_MARKET_COLLATERAL", "1000000000");
        vm.setEnv("MAX_PROTOCOL_COLLATERAL", "10000000000");
        vm.setEnv("MAX_INITIAL_LIQUIDITY", "500000000");
        vm.setEnv("CATEGORY_METADATA_BASE_URI", "https://arc-signal.xyz/categories");
        vm.setEnv("PROTOCOL_FEE_BPS", "50");
        vm.setEnv("LP_FEE_BPS", "100");
        vm.setEnv("ORACLE_IDENTIFIER", vm.toString(bytes32("PROBEX_YES_NO")));
        vm.setEnv("ORACLE_MIN_LIVENESS", "86400");
        vm.setEnv("ORACLE_MAX_LIVENESS", "604800");
        vm.setEnv("ORACLE_MIN_BOND", "25000000");
        vm.setEnv("ORACLE_RULES_HASH", vm.toString(keccak256("rules")));
        vm.setEnv("ORACLE_RULES_URI", "https://arc-signal.xyz/oracle-rules.json");
        vm.setEnv("EVENT_ORACLE_RULES_HASH", vm.toString(keccak256("event rules")));
        vm.setEnv("EVENT_ORACLE_RULES_URI", "https://arc-signal.xyz/oracle-rules-event.json");
        vm.setEnv("GIT_COMMIT", "");
    }

    /// One test for everything run() does: vm.setEnv is process-wide and Forge runs tests in parallel, so separate
    /// run() tests would race on EXPECTED_CHAIN_ID.
    function testRunChecksTheChainThenWritesOnlyTheDryRunManifest() public {
        _setRunEnv(31337);
        vm.expectRevert(bytes("not an Arc network"));
        script.run();

        vm.chainId(5042002);
        _setRunEnv(5042);
        vm.expectRevert(bytes("unexpected deployment chain"));
        script.run();

        // The real manifest is committed once testnet V3 is deployed, so compare it before and after.
        string memory real = "deployments/arc-5042002-v3.json";
        bool realExisted = vm.exists(real);
        bytes32 realBefore = realExisted ? keccak256(bytes(vm.readFile(real))) : bytes32(0);

        deployCodeTo("DeployProbexV3.t.sol:DeployMockUSDCV3", ARC_USDC);
        _setRunEnv(5042002);
        DeployProbexV3.Deployed memory d = script.run();

        string memory path = "deployments/dry-run/arc-5042002-v3.json";
        if (realExisted) {
            assertEq(keccak256(bytes(vm.readFile(real))), realBefore, "a dry run never changes the real manifest");
        } else {
            assertFalse(vm.exists(real), "a dry run never writes the real manifest");
        }
        string memory json = vm.readFile(path);
        assertEq(vm.parseJsonUint(json, ".protocolVersion"), 3);
        assertEq(vm.parseJsonUint(json, ".chainId"), 5042002);
        assertTrue(vm.parseJsonBool(json, ".dryRun"));
        assertEq(vm.parseJsonAddress(json, ".contracts.factory"), d.factory);
        assertEq(vm.parseJsonAddress(json, ".contracts.settlementOracle"), d.oracle);
        assertEq(vm.parseJsonAddress(json, ".contracts.router"), d.router);
        assertEq(vm.parseJsonAddress(json, ".contracts.usdc"), ARC_USDC);
        assertEq(vm.parseJsonAddress(json, ".roles.protocolAdmin"), admin);
        assertEq(vm.parseJsonAddress(json, ".roles.settlementArbiter"), arbiter);
        assertEq(vm.parseJsonAddress(json, ".roles.deployer"), deployer);
        assertEq(vm.parseJsonString(json, ".limits.hardMaxMarketCollateral"), "50000000000");
        assertEq(vm.parseJsonString(json, ".limits.maxMarketCollateral"), "1000000000");
        assertEq(vm.parseJsonUint(json, ".oraclePolicies.crypto.minLiveness"), 86400);
        assertEq(vm.parseJsonUint(json, ".oraclePolicies.event.minLiveness"), 86400);
        assertEq(vm.parseJsonBytes32(json, ".bytecodeHashes.factory"), d.factory.codehash);
        assertEq(vm.parseJsonString(json, ".broadcastLog"), "broadcast/DeployProbexV3.s.sol/5042002/run-latest.json");

        // A number that does not fit its field is refused, never cut down.
        vm.setEnv("PROTOCOL_FEE_BPS", "65586");
        vm.expectRevert(bytes("PROTOCOL_FEE_BPS is too large"));
        script.run();
        vm.setEnv("PROTOCOL_FEE_BPS", "50");
        vm.setEnv("ORACLE_MIN_LIVENESS", "18446744073709558816");
        vm.expectRevert(bytes("ORACLE_MIN_LIVENESS is too large"));
        script.run();
        vm.setEnv("ORACLE_MIN_LIVENESS", "86400");

        // check() reads the same file back and compares every contract with it.
        assertFalse(script.check(path), "admin transfers are still open");
        vm.etch(d.router, hex"00");
        vm.expectRevert(bytes("verify: code differs from the manifest: router"));
        script.check(path);
        vm.removeFile(path);
    }
}
