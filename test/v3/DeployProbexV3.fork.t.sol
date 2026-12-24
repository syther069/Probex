// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MarketCreationParams, MarketState} from "../../src/contracts/v3/ProbexTypesV3.sol";
import {ProbexFactoryV3} from "../../src/contracts/v3/ProbexFactoryV3.sol";
import {ProbexMarketV3} from "../../src/contracts/v3/ProbexMarketV3.sol";
import {ProbexSettlementOracleV3} from "../../src/contracts/v3/ProbexSettlementOracleV3.sol";
import {DeployProbexV3} from "../../script/DeployProbexV3.s.sol";

interface ISafeProxyFactory141 {
    function createProxyWithNonce(address singleton, bytes memory initializer, uint256 saltNonce)
        external
        returns (address proxy);
}

interface ISafe141 {
    function setup(
        address[] calldata owners,
        uint256 threshold,
        address to,
        bytes calldata data,
        address fallbackHandler,
        address paymentToken,
        uint256 payment,
        address payable paymentReceiver
    ) external;
    function getThreshold() external view returns (uint256);
    function enableModule(address module) external;
}

/// Mainnet fork rehearsal of DeployProbexV3 (mainnet plan PR 11). Runs only when ARC_MAINNET_RPC_URL is set, so CI
/// stays offline:
///   ARC_MAINNET_RPC_URL=https://rpc.mainnet.arc.io forge test --match-path test/v3/DeployProbexV3.fork.t.sol -vv
/// Everything happens on a local fork: the Safes, the deployment and the market. Nothing is sent to Arc. Plain forge
/// covers the deployment; the market test needs arc-forge (see below).
contract DeployProbexV3ForkTest is Test {
    address internal constant ARC_USDC = 0x3600000000000000000000000000000000000000;
    address internal constant SAFE_PROXY_FACTORY_141 = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;
    address internal constant SAFE_L2_141 = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;
    address internal constant COMPAT_FALLBACK_141 = 0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99;

    DeployProbexV3 internal script;
    address internal deployer = makeAddr("fork-deployer");
    address internal creator = makeAddr("fork-creator");
    address internal operator = makeAddr("fork-operator");
    address internal proposer = makeAddr("fork-proposer");

    function _fork() internal returns (bool) {
        string memory rpc = vm.envOr("ARC_MAINNET_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return false;
        }
        vm.createSelectFork(rpc);
        script = new DeployProbexV3();
        return true;
    }

    /// A real Safe v1.4.1 proxy (L2 singleton), 2 of 3, created through the factory deployed on Arc mainnet.
    function _safe(string memory name) internal returns (address) {
        address[] memory owners = new address[](3);
        owners[0] = makeAddr(string.concat(name, "-signer-1"));
        owners[1] = makeAddr(string.concat(name, "-signer-2"));
        owners[2] = makeAddr(string.concat(name, "-signer-3"));
        bytes memory init = abi.encodeCall(
            ISafe141.setup, (owners, 2, address(0), "", COMPAT_FALLBACK_141, address(0), 0, payable(address(0)))
        );
        return ISafeProxyFactory141(SAFE_PROXY_FACTORY_141)
            .createProxyWithNonce(SAFE_L2_141, init, uint256(keccak256(bytes(name))));
    }

    function _config(address adminSafe, address arbiterSafe)
        internal
        view
        returns (DeployProbexV3.DeploymentConfig memory c)
    {
        c.deployer = deployer;
        c.protocolAdmin = adminSafe;
        c.marketCreator = creator;
        c.resolutionOperator = operator;
        c.pauseGuardian = adminSafe;
        c.treasury = adminSafe;
        c.usdc = ARC_USDC;
        c.settlementProposer = proposer;
        c.settlementArbiter = arbiterSafe;
        // Placeholder limits for the rehearsal only. Launch limits are an owner decision (decision 3).
        c.hardMaxMarketCollateral = 50_000e6;
        c.hardMaxProtocolCollateral = 500_000e6;
        c.hardMaxInitialLiquidity = 5_000e6;
        c.maxMarketCollateral = 1_000e6;
        c.maxProtocolCollateral = 5_000e6;
        c.maxInitialLiquidity = 100e6;
        c.categoryBaseURI = "https://arc-signal.xyz/categories";
        c.protocolFeeBps = 50;
        c.lpFeeBps = 100;
        c.oracleIdentifier = bytes32("PROBEX_YES_NO");
        c.minLiveness = 2 hours;
        c.maxLiveness = 7 days;
        c.minBond = 25e6;
        c.rulesHash = keccak256("rules");
        c.rulesURI = "https://arc-signal.xyz/oracle-rules.json";
        c.eventRulesHash = keccak256("event rules");
        c.eventRulesURI = "https://arc-signal.xyz/oracle-rules-event.json";
    }

    function testRehearsesTheMainnetDeployOnAFork() public {
        if (!_fork()) return;
        assertEq(block.chainid, 5042, "forked Arc mainnet");
        address adminSafe = _safe("probex-admin");
        address arbiterSafe = _safe("probex-arbiter");
        assertEq(ISafe141(adminSafe).getThreshold(), 2);
        assertEq(adminSafe.codehash, script.SAFE_PROXY_141_CODEHASH(), "real Safe proxy code hash");

        DeployProbexV3.Deployed memory d = script.deploy(_config(adminSafe, arbiterSafe));
        ProbexFactoryV3 factory = ProbexFactoryV3(d.factory);
        assertEq(address(factory.collateral()), ARC_USDC);
        assertEq(factory.maxMarketCollateral(), 1_000e6);
        assertEq(ProbexSettlementOracleV3(d.oracle).arbiter(), arbiterSafe);
        assertEq(ProbexSettlementOracleV3(d.oracle).pendingOwner(), adminSafe);
        emit log_named_uint("fork block", block.number);
    }

    function testRehearsalRefusesAnEoaAdminOnMainnet() public {
        if (!_fork()) return;
        DeployProbexV3.DeploymentConfig memory c = _config(makeAddr("hot-admin"), _safe("probex-arbiter"));
        c.treasury = _safe("probex-treasury");
        c.pauseGuardian = c.treasury;
        vm.expectRevert(bytes("mainnet admin must be a Safe"));
        script.deploy(c);
    }

    /// A real Safe with a module enabled (through its own authorized call) is refused.
    function testRehearsalRefusesASafeWithAModule() public {
        if (!_fork()) return;
        address arbiterSafe = _safe("probex-arbiter");
        vm.prank(arbiterSafe);
        ISafe141(arbiterSafe).enableModule(makeAddr("module"));
        DeployProbexV3.DeploymentConfig memory c = _config(_safe("probex-admin"), arbiterSafe);
        vm.expectRevert(bytes("mainnet arbiter Safe must have no modules"));
        script.deploy(c);
    }

    /// Creates a market with real Arc USDC on the fork. On Arc the USDC ERC-20 is a view of the native balance
    /// (6 vs 18 decimals), so the creator is funded with vm.deal. Moving USDC uses Arc's native-balance precompile,
    /// which plain forge does not have (transferFrom fails with OpcodeNotFound, checked 2026-12-22), so this test
    /// runs only under arc-forge:
    ///   ARC_FORGE=true ARC_MAINNET_RPC_URL=https://rpc.mainnet.arc.io arc-forge test --match-path <this file>
    function testRehearsesAMarketWithArcUsdc() public {
        if (!vm.envOr("ARC_FORGE", false)) {
            vm.skip(true);
            return;
        }
        if (!_fork()) return;
        DeployProbexV3.Deployed memory d = script.deploy(_config(_safe("probex-admin"), _safe("probex-arbiter")));
        vm.deal(creator, 1_000e18);
        assertEq(IERC20(ARC_USDC).balanceOf(creator), 1_000e6, "native and ERC-20 views are one balance");

        uint64 close = uint64(block.timestamp + 1 days);
        vm.startPrank(creator);
        IERC20(ARC_USDC).approve(d.factory, type(uint256).max);
        (address m,) = ProbexFactoryV3(d.factory)
            .createMarket(
                MarketCreationParams({
                marketId: keccak256("fork-btc"),
                metadataSchemaVersion: 1,
                categoryId: 1,
                categoryVersion: 1,
                oraclePolicyId: 1,
                oraclePolicyVersion: 1,
                closeTime: close,
                liveness: 2 hours,
                voidAfter: close + 2 hours + 48 hours + 1 hours,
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
        assertEq(uint256(ProbexMarketV3(m).marketState()), uint256(MarketState.OPEN));
    }
}
