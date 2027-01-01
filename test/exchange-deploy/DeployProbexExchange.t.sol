// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Test} from "forge-std/Test.sol";
import {ExchangeAccess} from "../../src/contracts/exchange/ExchangeAccess.sol";
import {ProbexExchange} from "../../src/contracts/exchange/ProbexExchange.sol";
import {DeployProbexExchange} from "../../script/DeployProbexExchange.s.sol";

contract SixDecimals {
    function decimals() external pure returns (uint8) {
        return 6;
    }
}

/// Answers like a Safe. Behind the real code of a Safe proxy it stands in for the Safe contract itself.
contract SafeAnswers {
    address internal singleton;
    address[] internal owners;
    uint256 internal threshold;
    address internal module;

    function setUp(address[] memory owners_, uint256 threshold_) external {
        owners = owners_;
        threshold = threshold_;
    }

    function setModule(address module_) external {
        module = module_;
    }

    function getOwners() external view returns (address[] memory) {
        return owners;
    }

    function getThreshold() external view returns (uint256) {
        return threshold;
    }

    function getModulesPaginated(address, uint256) external view returns (address[] memory array, address next) {
        array = new address[](module == address(0) ? 0 : 1);
        if (module != address(0)) array[0] = module;
        next = address(0x1);
    }
}

contract DeployProbexExchangeTest is Test {
    address internal constant ARC_USDC = 0x3600000000000000000000000000000000000000;
    address internal constant SAFE_L2_141 = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;
    address internal constant SAFE_L2_150 = 0xEdd160fEBBD92E350D4D398fb636302fccd67C7e;
    /// The code of a Safe made by the factory of each version on Arc mainnet.
    bytes internal constant PROXY_141 =
        hex"608060405273ffffffffffffffffffffffffffffffffffffffff600054167fa619486e0000000000000000000000000000000000000000000000000000000060003514156050578060005260206000f35b3660008037600080366000845af43d6000803e60008114156070573d6000fd5b3d6000f3fea264697066735822122003d1488ee65e08fa41e58e888a9865554c535f2c77126a82cb4c0f917f31441364736f6c63430007060033";
    bytes internal constant PROXY_150 =
        hex"608060405260005463a619486e60003560e01c14156024578060601b606c5260206060f35b3660008037600080366000845af43d6000803e806040573d6000fd5b3d6000f3fea2646970667358221220e61834ebd2d8cd909d362bf67c47ef58fd665df38e6dd036ce65611101d072e964736f6c63430007060033";

    DeployProbexExchange internal script;
    DeployProbexExchange.Plan internal plan;

    function setUp() public {
        vm.chainId(5042);
        vm.etch(ARC_USDC, type(SixDecimals).runtimeCode);
        vm.etch(SAFE_L2_141, type(SafeAnswers).runtimeCode);
        vm.etch(SAFE_L2_150, type(SafeAnswers).runtimeCode);
        script = new DeployProbexExchange();
        plan.deployer = makeAddr("deployer");
        plan.setup.usdc = ARC_USDC;
        plan.setup.admin = _safe("admin safe", PROXY_150, SAFE_L2_150, 2);
        plan.setup.arbiter = _safe("arbiter safe", PROXY_141, SAFE_L2_141, 2);
        plan.setup.operator = makeAddr("operator");
        plan.setup.proposer = makeAddr("proposer");
        plan.setup.pauser = makeAddr("pauser");
        plan.setup.treasury = plan.setup.admin;
        plan.setup.limits = ExchangeAccess.Limits(10e6, 25e6, 50e6);
        plan.setup.hardLimits = ExchangeAccess.Limits(100e6, 1_000e6, 1_000e6);
    }

    function _safe(string memory name, bytes memory code, address singleton, uint256 threshold) internal returns (address safe) {
        safe = makeAddr(name);
        vm.etch(safe, code);
        vm.store(safe, bytes32(0), bytes32(uint256(uint160(singleton))));
        address[] memory owners = new address[](3);
        (owners[0], owners[1], owners[2]) = (makeAddr("signer 1"), makeAddr("signer 2"), makeAddr("signer 3"));
        SafeAnswers(safe).setUp(owners, threshold);
    }

    function _signer(address safe, address who) internal {
        address[] memory owners = new address[](3);
        (owners[0], owners[1], owners[2]) = (makeAddr("signer 1"), who, makeAddr("signer 3"));
        SafeAnswers(safe).setUp(owners, 2);
    }

    function _refused(string memory why) internal {
        vm.expectRevert(bytes(why));
        script.checkPlan(plan);
    }

    /// 0 deployer, 1 admin, 2 operator, 3 proposer, 4 arbiter, 5 pauser, 6 treasury.
    function _set(uint256 i, address who) internal {
        if (i == 0) plan.deployer = who;
        else if (i == 1) plan.setup.admin = who;
        else if (i == 2) plan.setup.operator = who;
        else if (i == 3) plan.setup.proposer = who;
        else if (i == 4) plan.setup.arbiter = who;
        else if (i == 5) plan.setup.pauser = who;
        else plan.setup.treasury = who;
    }

    function _get(uint256 i) internal view returns (address) {
        ExchangeAccess.Setup storage s = plan.setup;
        return [plan.deployer, s.admin, s.operator, s.proposer, s.arbiter, s.pauser, s.treasury][i];
    }

    // ---------------------------------------------------------------- the good case

    function testMakesTheExchangeAndReadsItBack() public {
        script.checkPlan(plan);
        script.checkNotDeployed(plan.deployer);
        address expected = vm.computeCreateAddress(plan.deployer, vm.getNonce(plan.deployer));
        script.explain(plan, expected);
        address exchange = script.deploy(plan);
        assertEq(exchange, expected);
        script.checkState(plan, exchange);
        script.checkCreation(plan, abi.encodePacked(type(ProbexExchange).creationCode, abi.encode(plan.setup)));
    }

    function testTheTreasuryMayBeTheAdminSafeOrAWalletOfItsOwn() public {
        script.checkPlan(plan);
        plan.setup.treasury = makeAddr("treasury");
        script.checkPlan(plan);
        script.checkState(plan, script.deploy(plan));
    }

    function testTheDeployingWalletCanDoNothingAfterwards() public {
        ProbexExchange ex = ProbexExchange(script.deploy(plan));
        bytes32[5] memory roles =
            [ex.DEFAULT_ADMIN_ROLE(), ex.OPERATOR_ROLE(), ex.PROPOSER_ROLE(), ex.ARBITER_ROLE(), ex.PAUSER_ROLE()];
        for (uint256 i; i < 5; ++i) {
            assertFalse(ex.hasRole(roles[i], plan.deployer));
        }
        vm.startPrank(plan.deployer);
        vm.expectRevert();
        ex.setPaused(true);
        vm.expectRevert();
        ex.grantRole(roles[4], plan.deployer);
        vm.expectRevert();
        ex.beginDefaultAdminTransfer(plan.deployer);
        vm.expectRevert();
        ex.scheduleTreasury(plan.deployer);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- what is refused

    function testRefusesAnotherChain() public {
        uint64[3] memory others = [uint64(5042002), 31337, 1];
        for (uint256 i; i < 3; ++i) {
            vm.chainId(others[i]);
            _refused("this is not Arc mainnet (chain 5042)");
        }
    }

    function testRefusesOtherUsdc() public {
        plan.setup.usdc = address(new SixDecimals());
        _refused("this is not the USDC of Arc");
    }

    function testRefusesAMissingWallet() public {
        for (uint256 i; i < 7; ++i) {
            address before = _get(i);
            _set(i, address(0));
            _refused("a wallet is missing");
            _set(i, before);
        }
        script.checkPlan(plan);
    }

    function testRefusesCompromisedAndTestnetWalletsEverywhere() public {
        address[2] memory stolen =
            [0x93c55fDC841835fB61b944C6970f334AD4A2A5d6, 0xA53Ad24909d9E5f4eE015b90EAA0fbA5C0B9A9a5];
        address[4] memory testnet = [
            0x6a9daC65A1F05B766D448360EaE885F76391FC8c,
            0x4c38dC03c3A7cc731e45F3d1AE52FA78095541fb,
            0xB54F8B18c26807411B064Ea336393EdF96013cCc,
            0x0D7B555b919218430307a0Da2462EC2519D0b16f
        ];
        for (uint256 i; i < 7; ++i) {
            address before = _get(i);
            for (uint256 k; k < 2; ++k) {
                _set(i, stolen[k]);
                _refused("a compromised wallet is used");
            }
            for (uint256 k; k < 4; ++k) {
                _set(i, testnet[k]);
                _refused("a wallet from testnet is used");
            }
            _set(i, before);
        }
    }

    function testRefusesOneWalletForTwoRoles() public {
        for (uint256 i; i < 7; ++i) {
            for (uint256 j; j < i; ++j) {
                if (j == 1 && i == 6) continue; // the treasury may be the admin Safe
                address before = _get(i);
                _set(i, _get(j));
                _refused("one wallet has two roles");
                _set(i, before);
            }
        }
        script.checkPlan(plan);
    }

    function testRefusesAnAdminOrArbiterWithoutCode() public {
        address admin = plan.setup.admin;
        plan.setup.admin = makeAddr("a normal wallet");
        _refused("the admin has no code on Arc: it must be a Safe");
        plan.setup.admin = admin;
        plan.setup.arbiter = makeAddr("a normal wallet");
        _refused("the arbiter has no code on Arc: it must be a Safe");
    }

    function testRefusesAContractThatOnlyLooksLikeASafe() public {
        SafeAnswers fake = new SafeAnswers();
        vm.store(address(fake), bytes32(0), bytes32(uint256(uint160(SAFE_L2_141))));
        plan.setup.arbiter = address(fake);
        _refused("the arbiter is a contract but not a Safe");
        // The real proxy code in front of a contract that is not a Safe.
        plan.setup.arbiter = _safe("other singleton", PROXY_141, address(fake), 2);
        _refused("the arbiter is a contract but not a Safe");
    }

    function testRefusesASafeWithOneSignatureOrAModule() public {
        address good = plan.setup.arbiter;
        plan.setup.arbiter = _safe("one signature", PROXY_141, SAFE_L2_141, 1);
        _refused("the arbiter Safe must need 2 signatures");
        plan.setup.arbiter = good;
        SafeAnswers(plan.setup.admin).setModule(makeAddr("module"));
        _refused("the admin Safe has a module");
    }

    function testRefusesASafeSignerThatIsUsedForSomethingElse() public {
        address[6] memory bad = [
            plan.deployer,
            plan.setup.operator,
            plan.setup.proposer,
            plan.setup.pauser,
            0x93c55fDC841835fB61b944C6970f334AD4A2A5d6,
            0x6a9daC65A1F05B766D448360EaE885F76391FC8c
        ];
        for (uint256 i; i < 6; ++i) {
            _signer(plan.setup.admin, bad[i]);
            _refused("a signer of the admin Safe is used for something else or must not be used");
        }
    }

    function testRefusesMoreThanOneThousandUsdcInTotal() public {
        plan.setup.hardLimits.total = 1_000e6 + 1;
        _refused("the permanent limits are above 1,000 USDC in total");
        plan.setup.limits = ExchangeAccess.Limits(10e6, 25e6, 1_001e6);
        _refused("the first limits are above 1,000 USDC in total");
        plan.setup.limits.total = 1_000e6;
        plan.setup.hardLimits.total = 1_000e6;
        script.checkPlan(plan);
    }

    function testRefusesLimitsThatMakeNoSense() public {
        plan.setup.limits = ExchangeAccess.Limits(0, 25e6, 50e6);
        _refused("limits must go up: order, market, total");
        plan.setup.limits = ExchangeAccess.Limits(30e6, 25e6, 50e6);
        _refused("limits must go up: order, market, total");
        plan.setup.limits = ExchangeAccess.Limits(10e6, 60e6, 50e6);
        _refused("limits must go up: order, market, total");
        plan.setup.limits = ExchangeAccess.Limits(200e6, 300e6, 400e6);
        _refused("a first limit is above its permanent limit");
    }

    function testRefusesASecondExchange() public {
        vm.setNonce(plan.deployer, 3);
        script.checkNotDeployed(plan.deployer); // other transactions do not matter
        address first = script.deploy(plan);
        vm.expectRevert(bytes("the deploying wallet made a contract that is not a paused exchange"));
        script.checkNotDeployed(plan.deployer);
        // Once the first one is paused, the same wallet may make the next one. Open again, it may not.
        vm.prank(plan.setup.pauser);
        ProbexExchange(first).setPaused(true);
        script.checkNotDeployed(plan.deployer);
        vm.prank(plan.setup.pauser);
        ProbexExchange(first).setPaused(false);
        vm.expectRevert(bytes("the deploying wallet made a contract that is not a paused exchange"));
        script.checkNotDeployed(plan.deployer);
        // A contract of another kind, also one that answers everything or nothing, is never taken for a paused exchange.
        vm.prank(plan.setup.pauser);
        ProbexExchange(first).setPaused(true);
        vm.etch(first, hex"00");
        vm.expectRevert(bytes("the deploying wallet made a contract that is not a paused exchange"));
        script.checkNotDeployed(plan.deployer);
        address old = makeAddr("old wallet");
        vm.setNonce(old, 20);
        vm.expectRevert(bytes("the deploying wallet is not new"));
        script.checkNotDeployed(old);
    }

    /// The trial: the first limits are the permanent ones, so not even the admin Safe can raise them.
    function testTheTrialCanNeverHoldMoreThanFiftyUsdc() public {
        plan.setup.hardLimits = plan.setup.limits;
        script.checkPlan(plan);
        address exchange = script.deploy(plan);
        script.explain(plan, exchange);
        script.checkState(plan, exchange);
        vm.prank(plan.setup.admin);
        vm.expectRevert(ExchangeAccess.InvalidSetup.selector);
        ProbexExchange(exchange).scheduleLimitRaise(ExchangeAccess.Limits(10e6, 25e6, 50e6 + 1));
    }

    /// A later exchange may have the same Safes and role wallets. Only the deploying wallet is a new one.
    function testASecondExchangeKeepsTheWalletsOfTheFirst() public {
        address first = script.deploy(plan);
        plan.deployer = makeAddr("second deployer");
        plan.setup.limits = ExchangeAccess.Limits(100e6, 250e6, 1_000e6);
        script.checkPlan(plan);
        script.checkNotDeployed(plan.deployer);
        address second = script.deploy(plan);
        assertTrue(first != second);
        script.checkState(plan, second);
    }

    // ---------------------------------------------------------------- reading back finds what is different

    function _differs(address exchange, string memory why) internal {
        vm.expectRevert(bytes(why));
        script.checkState(plan, exchange);
    }

    function testReadingBackFindsOtherSettings() public {
        address exchange = script.deploy(plan);
        DeployProbexExchange.Plan memory good = plan;

        plan.setup.limits.order = 9e6;
        _differs(exchange, "other limits");
        plan.setup.limits = good.setup.limits;
        plan.setup.hardLimits.market = 999e6;
        _differs(exchange, "other permanent limits");
        plan.setup.hardLimits = good.setup.hardLimits;
        plan.setup.treasury = makeAddr("treasury");
        _differs(exchange, "other treasury");
        plan.setup.treasury = good.setup.treasury;
        plan.setup.admin = makeAddr("someone");
        _differs(exchange, "other admin");
        plan.setup.admin = good.setup.admin;
        for (uint256 i = 2; i < 6; ++i) {
            address before = _get(i);
            _set(i, makeAddr("someone"));
            _differs(exchange, "a role is with another wallet");
            _set(i, before);
        }
        (plan.setup.pauser, plan.setup.proposer) = (good.setup.proposer, good.setup.pauser);
        _differs(exchange, "a role is with another wallet");
        (plan.setup.pauser, plan.setup.proposer) = (good.setup.pauser, good.setup.proposer);
        _differs(makeAddr("nothing here"), "there is no contract at this address");
        script.checkState(plan, exchange);
    }

    function testReadingBackFindsAChangeAfterwards() public {
        address exchange = script.deploy(plan);
        ProbexExchange ex = ProbexExchange(exchange);
        bytes32 role = ex.PAUSER_ROLE();
        uint256 clean = vm.snapshotState();

        vm.prank(plan.setup.admin);
        ex.grantRole(role, plan.deployer);
        _differs(exchange, "a role is with another wallet");
        vm.revertToState(clean);

        vm.prank(plan.setup.admin);
        ex.beginDefaultAdminTransfer(plan.deployer);
        _differs(exchange, "other admin");
        vm.revertToState(clean);

        vm.prank(plan.setup.admin);
        ex.scheduleLimitRaise(plan.setup.hardLimits);
        _differs(exchange, "a change of the limits is waiting");
        vm.revertToState(clean);

        vm.prank(plan.setup.pauser);
        ex.setPaused(true);
        _differs(exchange, "the exchange is paused");
    }

    function testRefusesOtherCodeOrOtherSettingsInTheTransaction() public {
        bytes memory input = abi.encodePacked(type(ProbexExchange).creationCode, abi.encode(plan.setup));
        script.checkCreation(plan, input);
        input[1000] ^= 0x01;
        vm.expectRevert(bytes("Arc has other code or other settings than this commit"));
        script.checkCreation(plan, input);
        input[1000] ^= 0x01;
        plan.setup.limits.total = 51e6;
        vm.expectRevert(bytes("Arc has other code or other settings than this commit"));
        script.checkCreation(plan, input);
    }

    // ---------------------------------------------------------------- settings and record

    /// One test, because every test of a run shares the environment.
    function testReadsTheSettingsInWholeUsdcAndWritesTheRecord() public {
        ExchangeAccess.Setup memory s = plan.setup;
        vm.setEnv("DEPLOYER_ADDRESS", vm.toString(plan.deployer));
        vm.setEnv("USDC_ADDRESS", vm.toString(s.usdc));
        vm.setEnv("ADMIN_SAFE", vm.toString(s.admin));
        vm.setEnv("ARBITER_SAFE", vm.toString(s.arbiter));
        vm.setEnv("PROPOSER_WALLET", vm.toString(s.proposer));
        vm.setEnv("PAUSER_WALLET", vm.toString(s.pauser));
        vm.setEnv("OPERATOR_WALLET", vm.toString(s.operator));
        vm.setEnv("TREASURY", vm.toString(s.treasury));
        vm.setEnv("LIMIT_ORDER_USDC", "10");
        vm.setEnv("LIMIT_MARKET_USDC", "25");
        vm.setEnv("LIMIT_TOTAL_USDC", "50");
        vm.setEnv("PERMANENT_ORDER_USDC", "100");
        vm.setEnv("PERMANENT_MARKET_USDC", "1000");
        vm.setEnv("PERMANENT_TOTAL_USDC", "1000");
        vm.setEnv("EXCHANGE_COMMIT", "a commit");
        vm.setEnv("EXCHANGE_NAME", "trial");
        assertEq(keccak256(abi.encode(script.readPlan())), keccak256(abi.encode(plan)));

        address exchange = script.deploy(plan);
        string memory json = script.recordJson(plan, exchange, 123, bytes32(uint256(7)));
        assertEq(vm.parseJsonString(json, ".name"), "trial");
        assertEq(vm.parseJsonAddress(json, ".exchange"), exchange);
        assertEq(vm.parseJsonUint(json, ".firstBlock"), 123);
        assertEq(vm.parseJsonUint(json, ".chainId"), 5042);
        assertEq(vm.parseJsonAddress(json, ".wallets.admin"), s.admin);
        assertEq(vm.parseJsonAddress(json, ".wallets.operator"), s.operator);
        assertEq(vm.parseJsonString(json, ".permanentLimitsUsdc"), "100 / 1000 / 1000");
        assertEq(vm.parseJsonBytes32(json, ".creationHash"), script.creationHash(plan));

        // 1,000 USDC typed with 6 decimals, and 50 typed with 18.
        string[2] memory typed = ["1000000000", "50000000000000000000"];
        for (uint256 i; i < 2; ++i) {
            vm.setEnv("LIMIT_TOTAL_USDC", typed[i]);
            vm.expectRevert(bytes("LIMIT_TOTAL_USDC is above 1,000 USDC (write whole USDC, without decimals)"));
            script.readPlan();
        }
        vm.setEnv("LIMIT_TOTAL_USDC", "50");

        // Two letters changed places, and an address without its large and small letters.
        string[2] memory wrong =
            ["0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAde", "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed"];
        for (uint256 i; i < 2; ++i) {
            vm.setEnv("PAUSER_WALLET", wrong[i]);
            vm.expectRevert();
            script.readPlan();
        }
        vm.setEnv("PAUSER_WALLET", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed");
        assertEq(script.readPlan().setup.pauser, 0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed);
    }
}
