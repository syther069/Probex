// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {ProbexCategoryRegistryV3} from "../src/contracts/v3/ProbexCategoryRegistryV3.sol";
import {ProbexOraclePolicyRegistryV3} from "../src/contracts/v3/ProbexOraclePolicyRegistryV3.sol";
import {ProbexProtocolFeeControllerV3} from "../src/contracts/v3/ProbexProtocolFeeControllerV3.sol";
import {ProbexFactoryV3} from "../src/contracts/v3/ProbexFactoryV3.sol";
import {ProbexMarketDeployerV3} from "../src/contracts/v3/ProbexMarketDeployerV3.sol";
import {ProbexPredictionMarketAMMDeployerV3} from "../src/contracts/v3/ProbexPredictionMarketAMMDeployerV3.sol";
import {ProbexSettlementOracleV3} from "../src/contracts/v3/ProbexSettlementOracleV3.sol";
import {ProbexRouterV3} from "../src/contracts/v3/ProbexRouterV3.sol";
import {OraclePolicyVersionData} from "../src/contracts/v3/ProbexTypesV3.sol";

/// What the script reads from a Safe proxy. The singleton address sits in storage slot 0 of every Safe proxy.
interface ISafeSigners {
    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
    function getModulesPaginated(address start, uint256 pageSize)
        external
        view
        returns (address[] memory array, address next);
}

/// Deploys a fresh Probex V3 stack on Arc mainnet (5042) or Arc testnet (5042002): settlement oracle, registries, fee
/// controller, deployers, factory and router. Mainnet plan PR 11, spec 6.5.
///
/// Dry run (sends nothing, writes deployments/dry-run/arc-<chain>-v3.json, which git ignores):
///   forge script script/DeployProbexV3.s.sol --rpc-url <arc rpc> --sender $DEPLOYER_ADDRESS
/// Broadcast, with an encrypted Foundry keystore, never a raw key (Circle use-arc rule):
///   forge script script/DeployProbexV3.s.sol --rpc-url <arc rpc> --account probex-deployer \
///     --sender $DEPLOYER_ADDRESS --broadcast
/// A broadcast writes deployments/arc-<chain>-v3.json from the simulation and refuses to overwrite one. The
/// transaction hashes are in broadcast/DeployProbexV3.s.sol/<chain>/run-latest.json. If a broadcast stops halfway,
/// continue it with scripts/deploy/deploy-v3.sh --resume, or delete the manifest and start over.
///
/// Checks on every network: the compromised wallets are refused in every role; the deployer holds no role; the
/// admin is separate from the operators and the arbiter; launch caps are within the hard caps; Arc networks use the
/// USDC predeploy. Mainnet adds: no wallet used on testnet; admin, arbiter and treasury are Safe 1.4.1 or 1.5.0
/// proxies with a threshold of at least 2 and signers that are not hot wallets; creator, operator and proposer are
/// separate wallets, and the pause guardian is none of them; proposer and arbiter differ; minimum liveness 2 hours; no
/// hard cap above 10 times its launch cap.
///
/// Handoff is two-step: ownership of the oracle and the default admin role of every AccessControl contract are
/// offered to PROTOCOL_ADMIN, who accepts (the admin role after 2 days). Operational roles move at once. The two
/// deployer contracts renounce their owner when they bind the factory. After the handoff, retire the deployer key.
contract DeployProbexV3 is Script {
    uint256 internal constant ARC_MAINNET = 5042;
    uint256 internal constant ARC_TESTNET = 5042002;
    address internal constant ARC_USDC = 0x3600000000000000000000000000000000000000;
    /// Safe v1.4.1 singletons, deployed on Arc mainnet at the canonical addresses (checked 2026-12-22).
    address internal constant SAFE_141 = 0x41675C099F32341bf84BFc5382aF534df5C7461a;
    address internal constant SAFE_L2_141 = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;
    /// Runtime code hash of a Safe v1.4.1 proxy made by the canonical SafeProxyFactory (read from Arc mainnet on
    /// 2026-12-22; the fork rehearsal checks it). A look-alike that stores a Safe singleton in slot 0 has other code.
    bytes32 public constant SAFE_PROXY_141_CODEHASH =
        0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c;
    /// Safe v1.5.0, which the Safe app uses on Arc mainnet unless another version is chosen (read on 2026-12-25).
    address internal constant SAFE_150 = 0xFf51A5898e281Db6DfC7855790607438dF2ca44b;
    address internal constant SAFE_L2_150 = 0xEdd160fEBBD92E350D4D398fb636302fccd67C7e;
    bytes32 public constant SAFE_PROXY_150_CODEHASH =
        0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f;
    /// Start of the Safe module list.
    address internal constant SAFE_SENTINEL = address(0x1);
    uint64 internal constant MAINNET_MIN_LIVENESS = 2 hours;
    /// Event markets: oracle policy 2 v1, 24 h minimum liveness, 50 USDC minimum bond.
    uint32 internal constant EVENT_POLICY_ID = 2;
    uint64 internal constant EVENT_MIN_LIVENESS = 24 hours;
    uint128 internal constant EVENT_MIN_BOND = 50e6;
    uint256 internal constant ROLE_COUNT = 8;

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
        /// Hard caps are immutable in V3: caps can later be raised only up to these.
        uint256 hardMaxMarketCollateral;
        uint256 hardMaxProtocolCollateral;
        uint256 hardMaxInitialLiquidity;
        /// Launch caps, set with lowerCaps before the deployer gives up the pauser role.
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

    /// Wallets known to be compromised (2026-11-20 incident). Never accepted in any role on any network.
    function _isCompromised(address a) internal pure returns (bool) {
        return a == 0x93c55fDC841835fB61b944C6970f334AD4A2A5d6 || a == 0xA53Ad24909d9E5f4eE015b90EAA0fbA5C0B9A9a5;
    }

    /// Wallets made on the development machine and used on testnet (V2.1 roles and the old deployer). They keep their
    /// testnet roles and are never used on mainnet. A future testnet set must be added here once it exists.
    function _isTestnetWallet(address a) internal pure returns (bool) {
        return a == 0x6a9daC65A1F05B766D448360EaE885F76391FC8c || a == 0x4c38dC03c3A7cc731e45F3d1AE52FA78095541fb
            || a == 0xB54F8B18c26807411B064Ea336393EdF96013cCc || a == 0x0D7B555b919218430307a0Da2462EC2519D0b16f;
    }

    function run() external returns (Deployed memory d) {
        require(block.chainid == ARC_MAINNET || block.chainid == ARC_TESTNET, "not an Arc network");
        require(block.chainid == vm.envUint("EXPECTED_CHAIN_ID"), "unexpected deployment chain");
        bool live = vm.isContext(VmSafe.ForgeContext.ScriptBroadcast);
        string memory gitCommit = vm.envOr("GIT_COMMIT", string(""));
        if (live && block.chainid == ARC_MAINNET) {
            require(_isCommitSha(gitCommit), "mainnet broadcast needs GIT_COMMIT, the audited 40-character SHA");
        }
        string memory path = manifestPath(block.chainid, live);
        if (live) require(!vm.exists(path), "manifest exists: a deployment is already recorded");

        DeploymentConfig memory config = _loadConfig();
        uint256 indexFromBlock = block.number;
        d = deploy(config);
        if (!live) vm.createDir("deployments/dry-run", true);
        vm.writeJson(manifestJson(config, d, !live, gitCommit, indexFromBlock), path);

        console2.log(live ? "Broadcast. Manifest:" : "Dry run, nothing sent. Manifest:", path);
        console2.log("ProbexFactoryV3", d.factory);
        console2.log("ProbexSettlementOracleV3", d.oracle);
        console2.log("ProbexRouterV3", d.router);
        console2.log("Index from block (deployment is at or after it)", indexFromBlock);
    }

    function manifestPath(uint256 chainId, bool live) public pure returns (string memory) {
        string memory file = string.concat("arc-", vm.toString(chainId), "-v3.json");
        return live ? string.concat("deployments/", file) : string.concat("deployments/dry-run/", file);
    }

    function deploy(DeploymentConfig memory config) public returns (Deployed memory d) {
        _checkConfig(config);
        vm.startBroadcast(config.deployer);
        d.categories = address(new ProbexCategoryRegistryV3(config.deployer));
        d.policies = address(new ProbexOraclePolicyRegistryV3(config.deployer));
        d.fees = address(new ProbexProtocolFeeControllerV3(config.deployer, config.treasury));
        d.oracle = address(
            new ProbexSettlementOracleV3(
                config.deployer, config.settlementProposer, config.settlementArbiter, config.usdc, config.treasury
            )
        );
        d.marketDeployer = address(new ProbexMarketDeployerV3(config.deployer));
        d.ammDeployer = address(new ProbexPredictionMarketAMMDeployerV3(config.deployer));
        d.factory = _deployFactory(config, d);
        d.router = address(new ProbexRouterV3(config.usdc, d.factory));
        ProbexMarketDeployerV3(d.marketDeployer).bindFactory(d.factory);
        ProbexPredictionMarketAMMDeployerV3(d.ammDeployer).bindFactory(d.factory);
        ProbexSettlementOracleV3(d.oracle).setFactory(d.factory);
        _registerCategories(ProbexCategoryRegistryV3(d.categories), config.categoryBaseURI);
        ProbexProtocolFeeControllerV3(d.fees).registerFeeVersion(config.protocolFeeBps, config.lpFeeBps);
        _registerPolicies(config, d);
        _setLaunchCaps(config, ProbexFactoryV3(d.factory));
        _handoff(config, d);
        vm.stopBroadcast();
        _verifyWiring(config, d);
        _verifyPolicies(config, d);
        _verifyRoles(config, d);
    }

    // ---------------------------------------------------------------- checks before anything is sent

    function _roles(DeploymentConfig memory c) internal pure returns (address[ROLE_COUNT] memory) {
        return [
            c.deployer,
            c.protocolAdmin,
            c.marketCreator,
            c.resolutionOperator,
            c.pauseGuardian,
            c.treasury,
            c.settlementProposer,
            c.settlementArbiter
        ];
    }

    function _checkConfig(DeploymentConfig memory c) internal view {
        address[ROLE_COUNT] memory roles = _roles(c);
        bool mainnet = block.chainid == ARC_MAINNET;
        for (uint256 i; i < ROLE_COUNT; ++i) {
            require(!_isCompromised(roles[i]), "compromised wallet in a role");
            require(!mainnet || !_isTestnetWallet(roles[i]), "mainnet refuses wallets used on testnet");
        }
        require(c.protocolAdmin != address(0), "protocol admin required");
        for (uint256 i; i < ROLE_COUNT; ++i) {
            require(roles[i] != address(0), "every role needs an address");
            require(i == 0 || roles[i] != c.deployer, "deployer must hold no role");
        }
        require(
            c.protocolAdmin != c.marketCreator && c.protocolAdmin != c.resolutionOperator
                && c.protocolAdmin != c.settlementProposer && c.protocolAdmin != c.settlementArbiter,
            "admin must differ from the operators and the arbiter"
        );
        require(
            c.maxMarketCollateral <= c.hardMaxMarketCollateral && c.maxProtocolCollateral <= c.hardMaxProtocolCollateral
                && c.maxInitialLiquidity <= c.hardMaxInitialLiquidity,
            "launch caps must not exceed the hard caps"
        );
        require(c.maxLiveness >= EVENT_MIN_LIVENESS, "max liveness must allow the 24 hour event policy");
        if (block.chainid == ARC_MAINNET || block.chainid == ARC_TESTNET) {
            require(c.usdc == ARC_USDC, "collateral must be Arc USDC");
        }
        if (mainnet) {
            _checkMainnet(c);
        } else if (!c.allowSingleOperator) {
            require(c.settlementProposer != c.settlementArbiter, "proposer and arbiter must differ");
        }
    }

    function _checkMainnet(DeploymentConfig memory c) internal view {
        require(!c.allowSingleOperator, "ALLOW_SINGLE_OPERATOR is testnet only");
        require(c.settlementProposer != c.settlementArbiter, "mainnet requires separate proposer and arbiter");
        require(
            c.marketCreator != c.resolutionOperator && c.marketCreator != c.settlementProposer
                && c.resolutionOperator != c.settlementProposer,
            "mainnet creator, operator and proposer must be separate wallets"
        );
        require(
            c.pauseGuardian != c.marketCreator && c.pauseGuardian != c.resolutionOperator
                && c.pauseGuardian != c.settlementProposer,
            "mainnet pause guardian must be separate from the hot wallets"
        );
        require(c.minLiveness >= MAINNET_MIN_LIVENESS, "mainnet minimum liveness is 2 hours");
        // These can never be changed or need a new policy, so extra zeros or the wrong decimals are caught here.
        require(
            c.hardMaxMarketCollateral <= 10 * c.maxMarketCollateral
                && c.hardMaxProtocolCollateral <= 10 * c.maxProtocolCollateral
                && c.hardMaxInitialLiquidity <= 10 * c.maxInitialLiquidity,
            "mainnet hard caps are more than 10 times the launch caps"
        );
        require(c.minBond >= 1e6 && c.minBond <= 100e6, "mainnet minimum bond must be 1 to 100 USDC");
        _requireSafe(c.protocolAdmin, "mainnet admin", c);
        _requireSafe(c.settlementArbiter, "mainnet arbiter", c);
        _requireSafe(c.treasury, "mainnet treasury", c);
    }

    /// A Safe 1.4.1 or 1.5.0 proxy (its exact code, not just any contract) with a threshold of at least 2 and no modules (a module executes
    /// transactions without signatures), whose signers are none of the hot wallets, the compromised wallets or the
    /// testnet wallets.
    function _requireSafe(address safe, string memory label, DeploymentConfig memory c) internal view {
        address singleton = address(uint160(uint256(vm.load(safe, bytes32(0)))));
        require(
            (safe.codehash == SAFE_PROXY_141_CODEHASH && (singleton == SAFE_141 || singleton == SAFE_L2_141))
                || (safe.codehash == SAFE_PROXY_150_CODEHASH && (singleton == SAFE_150 || singleton == SAFE_L2_150)),
            string.concat(label, " must be a Safe")
        );
        uint256 threshold = ISafeSigners(safe).getThreshold();
        address[] memory owners = ISafeSigners(safe).getOwners();
        require(
            threshold >= 2 && owners.length >= threshold, string.concat(label, " Safe needs at least 2 of its signers")
        );
        (address[] memory modules,) = ISafeSigners(safe).getModulesPaginated(SAFE_SENTINEL, 1);
        require(modules.length == 0, string.concat(label, " Safe must have no modules"));
        // A pauser that is a contract (normally the admin Safe) may sign for another Safe; a hot pauser key may not.
        address hotPauser = c.pauseGuardian.code.length == 0 ? c.pauseGuardian : address(0);
        for (uint256 i; i < owners.length; ++i) {
            address o = owners[i];
            require(!_isCompromised(o), "compromised wallet in a role");
            require(!_isTestnetWallet(o), "mainnet refuses wallets used on testnet");
            require(
                o != c.deployer && o != c.marketCreator && o != c.resolutionOperator && o != c.settlementProposer
                    && o != hotPauser,
                string.concat(label, " Safe signer must be a separate key")
            );
        }
    }

    function _isCommitSha(string memory s) internal pure returns (bool) {
        bytes memory b = bytes(s);
        if (b.length != 40) return false;
        for (uint256 i; i < 40; ++i) {
            bytes1 ch = b[i];
            if (!((ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f"))) return false;
        }
        return true;
    }

    // ---------------------------------------------------------------- deployment steps

    function _deployFactory(DeploymentConfig memory c, Deployed memory d) internal returns (address) {
        return address(
            new ProbexFactoryV3(
                c.deployer,
                c.usdc,
                d.categories,
                d.policies,
                d.fees,
                d.marketDeployer,
                d.ammDeployer,
                c.hardMaxMarketCollateral,
                c.hardMaxProtocolCollateral,
                c.hardMaxInitialLiquidity
            )
        );
    }

    /// The factory starts at its hard caps; the deployer, still pauser here, lowers them to the launch caps.
    function _setLaunchCaps(DeploymentConfig memory c, ProbexFactoryV3 factory) internal {
        if (
            c.maxMarketCollateral == c.hardMaxMarketCollateral && c.maxProtocolCollateral == c.hardMaxProtocolCollateral
                && c.maxInitialLiquidity == c.hardMaxInitialLiquidity
        ) return;
        factory.lowerCaps(c.maxMarketCollateral, c.maxProtocolCollateral, c.maxInitialLiquidity);
    }

    function _registerPolicies(DeploymentConfig memory c, Deployed memory d) internal {
        ProbexOraclePolicyRegistryV3 policies = ProbexOraclePolicyRegistryV3(d.policies);
        policies.registerVersion(1, 1, _policy(c, d, c.minLiveness, c.minBond, c.rulesHash, c.rulesURI));
        policies.registerVersion(
            EVENT_POLICY_ID, 1, _policy(c, d, EVENT_MIN_LIVENESS, EVENT_MIN_BOND, c.eventRulesHash, c.eventRulesURI)
        );
    }

    function _policy(
        DeploymentConfig memory c,
        Deployed memory d,
        uint64 minLiveness,
        uint128 minBond,
        bytes32 rulesHash,
        string memory rulesURI
    ) internal pure returns (OraclePolicyVersionData memory) {
        return OraclePolicyVersionData({
            adapter: d.oracle,
            oracle: d.oracle,
            bondCurrency: c.usdc,
            identifier: c.oracleIdentifier,
            minLiveness: minLiveness,
            maxLiveness: c.maxLiveness,
            minBond: minBond,
            rulesHash: rulesHash,
            rulesURI: rulesURI,
            activeForNewMarkets: true
        });
    }

    function _registerCategories(ProbexCategoryRegistryV3 registry, string memory baseURI) internal {
        bytes32 schema = keccak256("Probex binary market category schema v1");
        registry.registerVersion(1, 1, keccak256("CRYPTO"), schema, string.concat(baseURI, "/crypto-v1.json"));
        registry.registerVersion(2, 1, keccak256("SPORTS"), schema, string.concat(baseURI, "/sports-v1.json"));
        registry.registerVersion(3, 1, keccak256("POLITICS"), schema, string.concat(baseURI, "/politics-v1.json"));
        registry.registerVersion(4, 1, keccak256("TECHNOLOGY"), schema, string.concat(baseURI, "/technology-v1.json"));
        registry.registerVersion(5, 1, keccak256("ECONOMICS"), schema, string.concat(baseURI, "/economics-v1.json"));
        registry.registerVersion(6, 1, keccak256("CULTURE"), schema, string.concat(baseURI, "/culture-v1.json"));
    }

    /// Operational roles move now and the deployer renounces its own; ownership and admin roles are only offered.
    function _handoff(DeploymentConfig memory c, Deployed memory d) internal {
        ProbexCategoryRegistryV3 categories = ProbexCategoryRegistryV3(d.categories);
        ProbexOraclePolicyRegistryV3 policies = ProbexOraclePolicyRegistryV3(d.policies);
        ProbexProtocolFeeControllerV3 fees = ProbexProtocolFeeControllerV3(d.fees);
        ProbexFactoryV3 factory = ProbexFactoryV3(d.factory);

        categories.grantRole(categories.CATEGORY_ADMIN_ROLE(), c.protocolAdmin);
        policies.grantRole(policies.ORACLE_POLICY_ADMIN_ROLE(), c.protocolAdmin);
        fees.grantRole(fees.FEE_ADMIN_ROLE(), c.protocolAdmin);
        factory.grantRole(factory.MARKET_CREATOR_ROLE(), c.marketCreator);
        factory.grantRole(factory.RESOLUTION_OPERATOR_ROLE(), c.resolutionOperator);
        factory.grantRole(factory.PAUSER_ROLE(), c.pauseGuardian);

        categories.renounceRole(categories.CATEGORY_ADMIN_ROLE(), c.deployer);
        policies.renounceRole(policies.ORACLE_POLICY_ADMIN_ROLE(), c.deployer);
        fees.renounceRole(fees.FEE_ADMIN_ROLE(), c.deployer);
        factory.renounceRole(factory.MARKET_CREATOR_ROLE(), c.deployer);
        factory.renounceRole(factory.RESOLUTION_OPERATOR_ROLE(), c.deployer);
        factory.renounceRole(factory.PAUSER_ROLE(), c.deployer);

        categories.beginDefaultAdminTransfer(c.protocolAdmin);
        policies.beginDefaultAdminTransfer(c.protocolAdmin);
        fees.beginDefaultAdminTransfer(c.protocolAdmin);
        factory.beginDefaultAdminTransfer(c.protocolAdmin);
        ProbexSettlementOracleV3(d.oracle).transferOwnership(c.protocolAdmin);
    }

    // ---------------------------------------------------------------- checks after the deployment (read back)

    function _verifyWiring(DeploymentConfig memory c, Deployed memory d) internal view {
        ProbexFactoryV3 factory = ProbexFactoryV3(d.factory);
        ProbexSettlementOracleV3 oracle = ProbexSettlementOracleV3(d.oracle);
        require(oracle.factory() == d.factory && oracle.proposer() == c.settlementProposer, "verify: oracle wiring");
        require(oracle.arbiter() == c.settlementArbiter && oracle.treasury() == c.treasury, "verify: oracle roles");
        require(address(ProbexRouterV3(d.router).factory()) == d.factory, "verify: router factory");
        require(ProbexMarketDeployerV3(d.marketDeployer).factory() == d.factory, "verify: market deployer factory");
        require(
            ProbexPredictionMarketAMMDeployerV3(d.ammDeployer).factory() == d.factory, "verify: AMM deployer factory"
        );
        require(ProbexMarketDeployerV3(d.marketDeployer).owner() == address(0), "verify: market deployer has an owner");
        require(
            ProbexPredictionMarketAMMDeployerV3(d.ammDeployer).owner() == address(0),
            "verify: AMM deployer has an owner"
        );
        require(ProbexProtocolFeeControllerV3(d.fees).treasury() == c.treasury, "verify: fee treasury");
        require(factory.hardMaxMarketCollateral() == c.hardMaxMarketCollateral, "verify: hard caps");
        require(factory.hardMaxProtocolCollateral() == c.hardMaxProtocolCollateral, "verify: hard caps");
        require(factory.hardMaxInitialLiquidity() == c.hardMaxInitialLiquidity, "verify: hard caps");
        require(factory.maxMarketCollateral() == c.maxMarketCollateral, "verify: launch caps");
        require(factory.maxProtocolCollateral() == c.maxProtocolCollateral, "verify: launch caps");
        require(factory.maxInitialLiquidity() == c.maxInitialLiquidity, "verify: launch caps");
    }

    /// True once PROTOCOL_ADMIN has accepted the oracle and all four admin roles; until then each must be on offer to it.
    function _verifyRoles(DeploymentConfig memory c, Deployed memory d) internal view returns (bool accepted) {
        ProbexFactoryV3 factory = ProbexFactoryV3(d.factory);
        require(factory.hasRole(factory.MARKET_CREATOR_ROLE(), c.marketCreator), "verify: creator role");
        require(factory.hasRole(factory.RESOLUTION_OPERATOR_ROLE(), c.resolutionOperator), "verify: operator role");
        require(factory.hasRole(factory.PAUSER_ROLE(), c.pauseGuardian), "verify: pauser role");
        require(
            !factory.hasRole(factory.MARKET_CREATOR_ROLE(), c.deployer)
                && !factory.hasRole(factory.RESOLUTION_OPERATOR_ROLE(), c.deployer)
                && !factory.hasRole(factory.PAUSER_ROLE(), c.deployer),
            "verify: deployer kept a factory role"
        );
        ProbexCategoryRegistryV3 categories = ProbexCategoryRegistryV3(d.categories);
        ProbexOraclePolicyRegistryV3 policies = ProbexOraclePolicyRegistryV3(d.policies);
        ProbexProtocolFeeControllerV3 fees = ProbexProtocolFeeControllerV3(d.fees);
        require(
            !categories.hasRole(categories.CATEGORY_ADMIN_ROLE(), c.deployer)
                && !policies.hasRole(policies.ORACLE_POLICY_ADMIN_ROLE(), c.deployer)
                && !fees.hasRole(fees.FEE_ADMIN_ROLE(), c.deployer),
            "verify: deployer kept an admin role"
        );
        address[ROLE_COUNT] memory wallets = _roles(c);
        for (uint256 i; i < ROLE_COUNT; ++i) {
            address a = wallets[i];
            require(
                (a == c.marketCreator || !factory.hasRole(factory.MARKET_CREATOR_ROLE(), a))
                    && (a == c.resolutionOperator || !factory.hasRole(factory.RESOLUTION_OPERATOR_ROLE(), a))
                    && (a == c.pauseGuardian || !factory.hasRole(factory.PAUSER_ROLE(), a)),
                "verify: a wallet holds a role that is not its own"
            );
        }
        ProbexSettlementOracleV3 oracle = ProbexSettlementOracleV3(d.oracle);
        accepted = oracle.owner() == c.protocolAdmin;
        require(
            accepted || (oracle.owner() == c.deployer && oracle.pendingOwner() == c.protocolAdmin),
            "verify: oracle owner offer"
        );
        address[4] memory admins = [d.factory, d.categories, d.policies, d.fees];
        for (uint256 i; i < admins.length; ++i) {
            ProbexFactoryV3 target = ProbexFactoryV3(admins[i]);
            if (target.defaultAdmin() == c.protocolAdmin) continue;
            accepted = false;
            (address pending,) = target.pendingDefaultAdmin();
            require(target.defaultAdmin() == c.deployer && pending == c.protocolAdmin, "verify: admin offer");
        }
    }

    /// Reads a finished deployment back from the chain and compares it with the manifest and the environment. Sends
    /// nothing. deploy() checks only its own simulation, so run this after every broadcast and after the handoff:
    ///   bash scripts/deploy/deploy-v3.sh testnet|mainnet --check
    function check(string memory path) public view returns (bool accepted) {
        string memory json = vm.readFile(path);
        require(vm.parseJsonUint(json, ".chainId") == block.chainid, "manifest is for another chain");
        string[8] memory names = [
            "categoryRegistry",
            "oraclePolicyRegistry",
            "feeController",
            "settlementOracle",
            "marketDeployer",
            "ammDeployer",
            "factory",
            "router"
        ];
        address[8] memory a;
        for (uint256 i; i < names.length; ++i) {
            a[i] = vm.parseJsonAddress(json, string.concat(".contracts.", names[i]));
            require(
                a[i].codehash == vm.parseJsonBytes32(json, string.concat(".bytecodeHashes.", names[i])),
                string.concat("verify: code differs from the manifest: ", names[i])
            );
        }
        accepted = checkDeployment(_loadConfig(), Deployed(a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]));
        console2.log("Contracts, wiring, caps and roles match the manifest and the settings.");
        console2.log(accepted ? "Handoff: complete." : "Handoff: PROTOCOL_ADMIN still has to accept.");
    }

    function checkDeployment(DeploymentConfig memory c, Deployed memory d) public view returns (bool accepted) {
        _checkConfig(c);
        _verifyWiring(c, d);
        _verifyPolicies(c, d);
        accepted = _verifyRoles(c, d);
    }

    /// The versions new markets use.
    function _verifyPolicies(DeploymentConfig memory c, Deployed memory d) internal view {
        ProbexOraclePolicyRegistryV3 policies = ProbexOraclePolicyRegistryV3(d.policies);
        require(
            keccak256(abi.encode(policies.getVersion(1, 1)))
                    == keccak256(abi.encode(_policy(c, d, c.minLiveness, c.minBond, c.rulesHash, c.rulesURI)))
                && keccak256(abi.encode(policies.getVersion(EVENT_POLICY_ID, 1)))
                    == keccak256(
                        abi.encode(
                            _policy(c, d, EVENT_MIN_LIVENESS, EVENT_MIN_BOND, c.eventRulesHash, c.eventRulesURI)
                        )
                    ),
            "verify: oracle policies"
        );
        ProbexProtocolFeeControllerV3 fees = ProbexProtocolFeeControllerV3(d.fees);
        (uint16 protocolFeeBps, uint16 lpFeeBps,) = fees.feeVersions(fees.latestFeeVersion());
        require(protocolFeeBps == c.protocolFeeBps && lpFeeBps == c.lpFeeBps, "verify: fees");
    }

    // ---------------------------------------------------------------- manifest

    /// The deployment as JSON. Limits are decimal strings (USDC, 6 decimals), as in the V2 manifests.
    function manifestJson(
        DeploymentConfig memory c,
        Deployed memory d,
        bool dryRun,
        string memory gitCommit,
        uint256 indexFromBlock
    ) public returns (string memory) {
        string memory key = "probexV3";
        vm.serializeUint(key, "protocolVersion", 3);
        vm.serializeUint(key, "chainId", block.chainid);
        vm.serializeBool(key, "dryRun", dryRun);
        vm.serializeString(key, "gitCommit", gitCommit);
        vm.serializeString(key, "solcVersion", "0.8.35");
        vm.serializeString(key, "indexFromBlock", vm.toString(indexFromBlock));
        vm.serializeString(
            key,
            "broadcastLog",
            string.concat("broadcast/DeployProbexV3.s.sol/", vm.toString(block.chainid), "/run-latest.json")
        );
        vm.serializeString(key, "contracts", _contractsJson(c, d));
        vm.serializeString(key, "roles", _rolesJson(c));
        vm.serializeString(key, "limits", _limitsJson(c));
        vm.serializeString(key, "oraclePolicies", _policiesJson(c));
        return vm.serializeString(key, "bytecodeHashes", _hashesJson(d));
    }

    function _contractsJson(DeploymentConfig memory c, Deployed memory d) internal returns (string memory) {
        string memory key = "probexV3.contracts";
        vm.serializeAddress(key, "factory", d.factory);
        vm.serializeAddress(key, "marketDeployer", d.marketDeployer);
        vm.serializeAddress(key, "ammDeployer", d.ammDeployer);
        vm.serializeAddress(key, "categoryRegistry", d.categories);
        vm.serializeAddress(key, "oraclePolicyRegistry", d.policies);
        vm.serializeAddress(key, "feeController", d.fees);
        vm.serializeAddress(key, "settlementOracle", d.oracle);
        vm.serializeAddress(key, "router", d.router);
        return vm.serializeAddress(key, "usdc", c.usdc);
    }

    function _rolesJson(DeploymentConfig memory c) internal returns (string memory) {
        string memory key = "probexV3.roles";
        vm.serializeAddress(key, "deployer", c.deployer);
        vm.serializeAddress(key, "protocolAdmin", c.protocolAdmin);
        vm.serializeAddress(key, "marketCreator", c.marketCreator);
        vm.serializeAddress(key, "resolutionOperator", c.resolutionOperator);
        vm.serializeAddress(key, "pauseGuardian", c.pauseGuardian);
        vm.serializeAddress(key, "treasury", c.treasury);
        vm.serializeAddress(key, "settlementProposer", c.settlementProposer);
        return vm.serializeAddress(key, "settlementArbiter", c.settlementArbiter);
    }

    function _limitsJson(DeploymentConfig memory c) internal returns (string memory) {
        string memory key = "probexV3.limits";
        vm.serializeString(key, "hardMaxMarketCollateral", vm.toString(c.hardMaxMarketCollateral));
        vm.serializeString(key, "hardMaxProtocolCollateral", vm.toString(c.hardMaxProtocolCollateral));
        vm.serializeString(key, "hardMaxInitialLiquidity", vm.toString(c.hardMaxInitialLiquidity));
        vm.serializeString(key, "maxMarketCollateral", vm.toString(c.maxMarketCollateral));
        vm.serializeString(key, "maxProtocolCollateral", vm.toString(c.maxProtocolCollateral));
        return vm.serializeString(key, "maxInitialLiquidity", vm.toString(c.maxInitialLiquidity));
    }

    function _policiesJson(DeploymentConfig memory c) internal returns (string memory) {
        string memory crypto = "probexV3.policy1";
        vm.serializeUint(crypto, "policyId", 1);
        vm.serializeUint(crypto, "minLiveness", c.minLiveness);
        vm.serializeUint(crypto, "maxLiveness", c.maxLiveness);
        vm.serializeString(crypto, "minBond", vm.toString(uint256(c.minBond)));
        vm.serializeBytes32(crypto, "rulesHash", c.rulesHash);
        crypto = vm.serializeString(crypto, "rulesURI", c.rulesURI);

        string memory eventPolicy = "probexV3.policy2";
        vm.serializeUint(eventPolicy, "policyId", EVENT_POLICY_ID);
        vm.serializeUint(eventPolicy, "minLiveness", EVENT_MIN_LIVENESS);
        vm.serializeUint(eventPolicy, "maxLiveness", c.maxLiveness);
        vm.serializeString(eventPolicy, "minBond", vm.toString(uint256(EVENT_MIN_BOND)));
        vm.serializeBytes32(eventPolicy, "rulesHash", c.eventRulesHash);
        eventPolicy = vm.serializeString(eventPolicy, "rulesURI", c.eventRulesURI);

        string memory key = "probexV3.policies";
        vm.serializeString(key, "crypto", crypto);
        return vm.serializeString(key, "event", eventPolicy);
    }

    function _hashesJson(Deployed memory d) internal returns (string memory) {
        string memory key = "probexV3.hashes";
        vm.serializeBytes32(key, "factory", d.factory.codehash);
        vm.serializeBytes32(key, "marketDeployer", d.marketDeployer.codehash);
        vm.serializeBytes32(key, "ammDeployer", d.ammDeployer.codehash);
        vm.serializeBytes32(key, "categoryRegistry", d.categories.codehash);
        vm.serializeBytes32(key, "oraclePolicyRegistry", d.policies.codehash);
        vm.serializeBytes32(key, "feeController", d.fees.codehash);
        vm.serializeBytes32(key, "settlementOracle", d.oracle.codehash);
        return vm.serializeBytes32(key, "router", d.router.codehash);
    }

    // ---------------------------------------------------------------- environment

    /// Refuses a number that does not fit instead of cutting it down.
    function _envUint(string memory name, uint256 max) internal view returns (uint256 value) {
        value = vm.envUint(name);
        require(value <= max, string.concat(name, " is too large"));
    }

    function _loadConfig() internal view returns (DeploymentConfig memory c) {
        c.deployer = vm.envAddress("DEPLOYER_ADDRESS");
        c.protocolAdmin = vm.envAddress("PROTOCOL_ADMIN");
        c.marketCreator = vm.envAddress("MARKET_CREATOR");
        c.resolutionOperator = vm.envAddress("RESOLUTION_OPERATOR");
        c.pauseGuardian = vm.envAddress("PAUSE_GUARDIAN");
        c.treasury = vm.envAddress("PROTOCOL_TREASURY");
        c.usdc = vm.envAddress("USDC_ADDRESS");
        c.settlementProposer = vm.envAddress("SETTLEMENT_PROPOSER");
        c.settlementArbiter = vm.envAddress("SETTLEMENT_ARBITER");
        c.allowSingleOperator = vm.envOr("ALLOW_SINGLE_OPERATOR", false);
        // Launch limits are an owner decision (mainnet plan decision 3): no defaults, every value is required.
        c.hardMaxMarketCollateral = vm.envUint("HARD_MAX_MARKET_COLLATERAL");
        c.hardMaxProtocolCollateral = vm.envUint("HARD_MAX_PROTOCOL_COLLATERAL");
        c.hardMaxInitialLiquidity = vm.envUint("HARD_MAX_INITIAL_LIQUIDITY");
        c.maxMarketCollateral = vm.envUint("MAX_MARKET_COLLATERAL");
        c.maxProtocolCollateral = vm.envUint("MAX_PROTOCOL_COLLATERAL");
        c.maxInitialLiquidity = vm.envUint("MAX_INITIAL_LIQUIDITY");
        c.categoryBaseURI = vm.envString("CATEGORY_METADATA_BASE_URI");
        c.protocolFeeBps = uint16(_envUint("PROTOCOL_FEE_BPS", type(uint16).max));
        c.lpFeeBps = uint16(_envUint("LP_FEE_BPS", type(uint16).max));
        c.oracleIdentifier = vm.envBytes32("ORACLE_IDENTIFIER");
        c.minLiveness = uint64(_envUint("ORACLE_MIN_LIVENESS", type(uint64).max));
        c.maxLiveness = uint64(_envUint("ORACLE_MAX_LIVENESS", type(uint64).max));
        c.minBond = uint128(_envUint("ORACLE_MIN_BOND", type(uint128).max));
        c.rulesHash = vm.envBytes32("ORACLE_RULES_HASH");
        c.rulesURI = vm.envString("ORACLE_RULES_URI");
        // Required: the hash must be keccak256 of the exact bytes served at the URI, so there is no default.
        c.eventRulesHash = vm.envBytes32("EVENT_ORACLE_RULES_HASH");
        c.eventRulesURI = vm.envString("EVENT_ORACLE_RULES_URI");
    }
}
