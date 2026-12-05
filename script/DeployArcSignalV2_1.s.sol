// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Script, console2} from "forge-std/Script.sol";
import {CategoryRegistryV2_1} from "../src/contracts/v2_1/CategoryRegistryV2_1.sol";
import {OraclePolicyRegistryV2_1} from "../src/contracts/v2_1/OraclePolicyRegistryV2_1.sol";
import {ProtocolFeeControllerV2_1} from "../src/contracts/v2_1/ProtocolFeeControllerV2_1.sol";
import {ArcSignalFactoryV2_1} from "../src/contracts/v2_1/ArcSignalFactoryV2_1.sol";
import {ArcSignalMarketDeployerV2_1} from "../src/contracts/v2_1/ArcSignalMarketDeployerV2_1.sol";
import {PredictionMarketAMMDeployerV2_1} from "../src/contracts/v2_1/PredictionMarketAMMDeployerV2_1.sol";
import {ArcSignalSettlementOracleV2_1} from "../src/contracts/v2_1/ArcSignalSettlementOracleV2_1.sol";
import {ArcSignalRouterV2_1} from "../src/contracts/v2_1/ArcSignalRouterV2_1.sol";
import {OraclePolicyVersionData} from "../src/contracts/v2_1/ArcSignalTypesV2_1.sol";

/// Deploys a fresh ArcSignal V2.1 stack (rebuild plan Phase 4): settlement oracle (its own adapter, bound to the
/// factory), registries, fee controller, deployers, factory and router.
///
/// Signing: use an encrypted Foundry keystore, never a raw key (Circle use-arc rule):
///   cast wallet import arcsignal-deployer --interactive
///   forge script script/DeployArcSignalV2_1.s.sol --rpc-url $ARC_TESTNET_RPC_URL \
///     --account arcsignal-deployer --sender $DEPLOYER_ADDRESS --broadcast
///
/// Handoff is two-step: the oracle owner and the admin role of every AccessControl contract are offered to
/// PROTOCOL_ADMIN, who accepts (the admin role after 2 days). Operational roles move at once and the deployer keeps none.
/// Safety: refuses the known-compromised wallets in every role; proposer != arbiter unless ALLOW_SINGLE_OPERATOR
/// (never on mainnet); mainnet minimum liveness 2 hours. The admin is non-zero, not the deployer and holds no
/// operational role; on mainnet the admin and the arbiter must be contracts (Safe multisigs). After the handoff,
/// retire the deployer key (docs/audit/v2_1/README.md, deployment runbook).
contract DeployArcSignalV2_1 is Script {
    uint256 internal constant ARC_MAINNET = 5042;
    uint64 internal constant MAINNET_MIN_LIVENESS = 2 hours;
    /// X Intents event markets (spec section 7): oracle policy 2 v1, 24 h minimum liveness, 50 USDC minimum bond.
    uint32 internal constant EVENT_POLICY_ID = 2;
    uint64 internal constant EVENT_MIN_LIVENESS = 24 hours;
    uint128 internal constant EVENT_MIN_BOND = 50e6;

    struct DeploymentConfig {
        address deployer;
        address protocolAdmin;
        address marketCreator;
        address resolutionOperator;
        address pauseGuardian;
        address treasury;
        address usdc;
        address settlementProposer;
        address settlementArbiter;
        bool allowSingleOperator;
        uint256 maxMarketCollateral;
        uint256 maxProtocolCollateral;
        uint256 maxInitialLiquidity;
        string categoryBaseURI;
        uint16 protocolFeeBps;
        uint16 lpFeeBps;
        bytes32 oracleIdentifier;
        uint64 minLiveness;
        uint64 maxLiveness;
        uint128 minBond;
        bytes32 rulesHash;
        string rulesURI;
        bytes32 eventRulesHash;
        string eventRulesURI;
    }

    struct Deployed {
        address categories;
        address policies;
        address fees;
        address oracle;
        address marketDeployer;
        address ammDeployer;
        address factory;
        address router;
    }

    /// Wallets known to be compromised (2026-11-20 incident). Never accept them in any role.
    function _isCompromised(address a) internal pure returns (bool) {
        return a == 0x93c55fDC841835fB61b944C6970f334AD4A2A5d6 || a == 0xA53Ad24909d9E5f4eE015b90EAA0fbA5C0B9A9a5;
    }

    function run() external {
        DeploymentConfig memory config = _loadConfig();
        require(block.chainid == vm.envUint("EXPECTED_CHAIN_ID"), "unexpected deployment chain");
        Deployed memory d = deploy(config);
        console2.log("CategoryRegistryV2_1", d.categories);
        console2.log("OraclePolicyRegistryV2_1", d.policies);
        console2.log("ProtocolFeeControllerV2_1", d.fees);
        console2.log("ArcSignalSettlementOracleV2_1", d.oracle);
        console2.log("ArcSignalMarketDeployerV2_1", d.marketDeployer);
        console2.log("PredictionMarketAMMDeployerV2_1", d.ammDeployer);
        console2.log("ArcSignalFactoryV2_1", d.factory);
        console2.log("ArcSignalRouterV2_1", d.router);
        console2.log("Deployment block (NEXT_PUBLIC_ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK)", block.number);
    }

    function deploy(DeploymentConfig memory config) public returns (Deployed memory d) {
        _checkConfig(config);
        vm.startBroadcast(config.deployer);
        d.categories = address(new CategoryRegistryV2_1(config.deployer));
        d.policies = address(new OraclePolicyRegistryV2_1(config.deployer));
        d.fees = address(new ProtocolFeeControllerV2_1(config.deployer, config.treasury));
        d.oracle = address(new ArcSignalSettlementOracleV2_1(
            config.deployer, config.settlementProposer, config.settlementArbiter, config.usdc, config.treasury
        ));
        d.marketDeployer = address(new ArcSignalMarketDeployerV2_1(config.deployer));
        d.ammDeployer = address(new PredictionMarketAMMDeployerV2_1(config.deployer));
        d.factory = _deployFactory(config, d);
        d.router = address(new ArcSignalRouterV2_1(config.usdc, d.factory));
        ArcSignalMarketDeployerV2_1(d.marketDeployer).bindFactory(d.factory);
        PredictionMarketAMMDeployerV2_1(d.ammDeployer).bindFactory(d.factory);
        ArcSignalSettlementOracleV2_1(d.oracle).setFactory(d.factory);
        _registerCategories(CategoryRegistryV2_1(d.categories), config.categoryBaseURI);
        ProtocolFeeControllerV2_1(d.fees).registerFeeVersion(config.protocolFeeBps, config.lpFeeBps);
        _registerPolicy(config, d);
        _registerEventPolicy(config, d);
        _handoff(config, d);
        vm.stopBroadcast();
    }

    function _deployFactory(DeploymentConfig memory config, Deployed memory d) internal returns (address) {
        return address(new ArcSignalFactoryV2_1(
            config.deployer, config.usdc, d.categories, d.policies, d.fees, d.marketDeployer, d.ammDeployer,
            config.maxMarketCollateral, config.maxProtocolCollateral, config.maxInitialLiquidity
        ));
    }

    function _registerPolicy(DeploymentConfig memory config, Deployed memory d) internal {
        OraclePolicyRegistryV2_1(d.policies).registerVersion(
            1,
            1,
            OraclePolicyVersionData({
                adapter: d.oracle,
                oracle: d.oracle,
                bondCurrency: config.usdc,
                identifier: config.oracleIdentifier,
                minLiveness: config.minLiveness,
                maxLiveness: config.maxLiveness,
                minBond: config.minBond,
                rulesHash: config.rulesHash,
                rulesURI: config.rulesURI,
                activeForNewMarkets: true
            })
        );
    }

    /// Policy 2 v1 for X Intent event markets: same oracle and adapter as policy 1, its own rules, 24 h liveness and a
    /// 50 USDC minimum bond. Registered while the deployer still holds the policy admin role (before the handoff).
    function _registerEventPolicy(DeploymentConfig memory config, Deployed memory d) internal {
        OraclePolicyRegistryV2_1(d.policies).registerVersion(
            EVENT_POLICY_ID,
            1,
            OraclePolicyVersionData({
                adapter: d.oracle,
                oracle: d.oracle,
                bondCurrency: config.usdc,
                identifier: config.oracleIdentifier,
                minLiveness: EVENT_MIN_LIVENESS,
                maxLiveness: config.maxLiveness,
                minBond: EVENT_MIN_BOND,
                rulesHash: config.eventRulesHash,
                rulesURI: config.eventRulesURI,
                activeForNewMarkets: true
            })
        );
    }

    function _checkConfig(DeploymentConfig memory c) internal view {
        require(!_isCompromised(c.deployer), "deployer wallet is compromised");
        require(c.maxLiveness >= EVENT_MIN_LIVENESS, "max liveness must allow the 24 hour event policy");
        require(!_isCompromised(c.protocolAdmin), "protocol admin wallet is compromised");
        require(!_isCompromised(c.marketCreator), "market creator wallet is compromised");
        require(!_isCompromised(c.resolutionOperator), "resolution operator wallet is compromised");
        require(!_isCompromised(c.pauseGuardian), "pause guardian wallet is compromised");
        require(!_isCompromised(c.treasury), "treasury wallet is compromised");
        require(c.settlementProposer != address(0) && c.settlementArbiter != address(0), "settlement roles required");
        require(!_isCompromised(c.settlementProposer), "settlement proposer wallet is compromised");
        require(!_isCompromised(c.settlementArbiter), "settlement arbiter wallet is compromised");
        // Review I5: the admin is a real holder, not the deployer, and holds no operational role.
        require(c.protocolAdmin != address(0), "protocol admin required");
        require(c.protocolAdmin != c.deployer, "admin must not be the deployer");
        require(
            c.protocolAdmin != c.marketCreator && c.protocolAdmin != c.resolutionOperator
                && c.protocolAdmin != c.settlementProposer && c.protocolAdmin != c.settlementArbiter,
            "admin must differ from the operators and the arbiter"
        );
        if (block.chainid == ARC_MAINNET) {
            require(c.settlementProposer != c.settlementArbiter, "mainnet requires separate proposer and arbiter");
            require(c.protocolAdmin.code.length > 0, "mainnet admin must be a contract (Safe)");
            require(c.settlementArbiter.code.length > 0, "mainnet arbiter must be a contract (Safe)");
            require(c.minLiveness >= MAINNET_MIN_LIVENESS, "mainnet minimum liveness is 2 hours");
        } else if (!c.allowSingleOperator) {
            require(c.settlementProposer != c.settlementArbiter, "proposer and arbiter must differ");
        }
    }

    function _loadConfig() private view returns (DeploymentConfig memory config) {
        config.deployer = vm.envAddress("DEPLOYER_ADDRESS");
        config.protocolAdmin = vm.envAddress("PROTOCOL_ADMIN");
        config.marketCreator = vm.envAddress("MARKET_CREATOR");
        config.resolutionOperator = vm.envAddress("RESOLUTION_OPERATOR");
        config.pauseGuardian = vm.envAddress("PAUSE_GUARDIAN");
        config.treasury = vm.envAddress("PROTOCOL_TREASURY");
        config.usdc = vm.envAddress("USDC_ADDRESS");
        config.settlementProposer = vm.envAddress("SETTLEMENT_PROPOSER");
        config.settlementArbiter = vm.envAddress("SETTLEMENT_ARBITER");
        config.allowSingleOperator = vm.envOr("ALLOW_SINGLE_OPERATOR", false);
        config.maxMarketCollateral = vm.envUint("MAX_MARKET_COLLATERAL");
        config.maxProtocolCollateral = vm.envUint("MAX_PROTOCOL_COLLATERAL");
        config.maxInitialLiquidity = vm.envUint("MAX_INITIAL_LIQUIDITY");
        config.categoryBaseURI = vm.envString("CATEGORY_METADATA_BASE_URI");
        config.protocolFeeBps = uint16(vm.envUint("PROTOCOL_FEE_BPS"));
        config.lpFeeBps = uint16(vm.envUint("LP_FEE_BPS"));
        config.oracleIdentifier = vm.envBytes32("ORACLE_IDENTIFIER");
        config.minLiveness = uint64(vm.envUint("ORACLE_MIN_LIVENESS"));
        config.maxLiveness = uint64(vm.envUint("ORACLE_MAX_LIVENESS"));
        config.minBond = uint128(vm.envUint("ORACLE_MIN_BOND"));
        config.rulesHash = vm.envBytes32("ORACLE_RULES_HASH");
        config.rulesURI = vm.envString("ORACLE_RULES_URI");
        _loadEventPolicyConfig(config);
    }

    /// EVENT_ORACLE_RULES_HASH / EVENT_ORACLE_RULES_URI are optional; unset or empty uses the defaults below.
    function _loadEventPolicyConfig(DeploymentConfig memory config) private view {
        string memory hashValue = vm.envOr("EVENT_ORACLE_RULES_HASH", string(""));
        config.eventRulesHash = bytes(hashValue).length == 0
            ? keccak256("ArcSignal X Intents event oracle rules v1")
            : vm.parseBytes32(hashValue);
        string memory uri = vm.envOr("EVENT_ORACLE_RULES_URI", string(""));
        config.eventRulesURI = bytes(uri).length == 0 ? "ipfs://arcsignal/oracle/event-settlement-v1" : uri;
    }

    function _registerCategories(CategoryRegistryV2_1 registry, string memory baseURI) private {
        bytes32 schema = keccak256("ArcSignal binary market category schema v1");
        registry.registerVersion(1, 1, keccak256("CRYPTO"), schema, string.concat(baseURI, "/crypto-v1.json"));
        registry.registerVersion(2, 1, keccak256("SPORTS"), schema, string.concat(baseURI, "/sports-v1.json"));
        registry.registerVersion(3, 1, keccak256("POLITICS"), schema, string.concat(baseURI, "/politics-v1.json"));
        registry.registerVersion(4, 1, keccak256("TECHNOLOGY"), schema, string.concat(baseURI, "/technology-v1.json"));
        registry.registerVersion(5, 1, keccak256("ECONOMICS"), schema, string.concat(baseURI, "/economics-v1.json"));
        registry.registerVersion(6, 1, keccak256("CULTURE"), schema, string.concat(baseURI, "/culture-v1.json"));
    }

    /// Operational roles move now; ownership and the admin role are only offered (two-step).
    function _handoff(DeploymentConfig memory c, Deployed memory d) private {
        CategoryRegistryV2_1 categories = CategoryRegistryV2_1(d.categories);
        OraclePolicyRegistryV2_1 policies = OraclePolicyRegistryV2_1(d.policies);
        ProtocolFeeControllerV2_1 fees = ProtocolFeeControllerV2_1(d.fees);
        ArcSignalFactoryV2_1 factory = ArcSignalFactoryV2_1(d.factory);

        categories.grantRole(categories.CATEGORY_ADMIN_ROLE(), c.protocolAdmin);
        policies.grantRole(policies.ORACLE_POLICY_ADMIN_ROLE(), c.protocolAdmin);
        fees.grantRole(fees.FEE_ADMIN_ROLE(), c.protocolAdmin);
        factory.grantRole(factory.MARKET_CREATOR_ROLE(), c.marketCreator);
        factory.grantRole(factory.RESOLUTION_OPERATOR_ROLE(), c.resolutionOperator);
        factory.grantRole(factory.PAUSER_ROLE(), c.pauseGuardian);

        if (c.protocolAdmin != c.deployer) {
            categories.renounceRole(categories.CATEGORY_ADMIN_ROLE(), c.deployer);
            policies.renounceRole(policies.ORACLE_POLICY_ADMIN_ROLE(), c.deployer);
            fees.renounceRole(fees.FEE_ADMIN_ROLE(), c.deployer);
            categories.beginDefaultAdminTransfer(c.protocolAdmin);
            policies.beginDefaultAdminTransfer(c.protocolAdmin);
            fees.beginDefaultAdminTransfer(c.protocolAdmin);
            factory.beginDefaultAdminTransfer(c.protocolAdmin);
            ArcSignalSettlementOracleV2_1(d.oracle).transferOwnership(c.protocolAdmin);
        }
        if (c.marketCreator != c.deployer) factory.renounceRole(factory.MARKET_CREATOR_ROLE(), c.deployer);
        if (c.resolutionOperator != c.deployer) factory.renounceRole(factory.RESOLUTION_OPERATOR_ROLE(), c.deployer);
        if (c.pauseGuardian != c.deployer) factory.renounceRole(factory.PAUSER_ROLE(), c.deployer);
    }
}
