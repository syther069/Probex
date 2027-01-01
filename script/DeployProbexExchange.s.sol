// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {ExchangeAccess} from "../src/contracts/exchange/ExchangeAccess.sol";
import {ProbexExchange} from "../src/contracts/exchange/ProbexExchange.sol";

/// What the script reads from a Safe.
interface ISafeFacts {
    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
    function getModulesPaginated(address start, uint256 pageSize) external view returns (address[] memory, address);
}

/// Puts the one ProbexExchange on Arc mainnet. Use scripts/deploy/deploy-exchange.sh, which runs this from a clean copy of
/// the commit; docs/mainnet/exchange-runbook.md has the steps. No private key is read here: forge signs with an encrypted
/// keystore.
///
/// run()     checks the settings, says in words what they mean and makes the contract. Without --broadcast nothing is sent.
/// confirm() reads a finished deployment back from Arc and writes the record. A record exists only after that.
contract DeployProbexExchange is Script {
    uint256 internal constant ARC_MAINNET = 5042;
    address internal constant ARC_USDC = 0x3600000000000000000000000000000000000000;
    /// The most USDC in all markets together, for the first limits and for the permanent ones. In whole USDC.
    uint256 public constant MOST_TOTAL = 1_000;

    /// Safe 1.4.1 and 1.5.0 on Arc mainnet: the code hash of a Safe made by their factory, and the contracts it may use. The
    /// same values as in DeployProbexV3.s.sol. 1.5.0 was used again on a copy of Arc on 2026-12-30. A look-alike has another hash.
    bytes32 public constant SAFE_141_CODEHASH = 0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c;
    address internal constant SAFE_141 = 0x41675C099F32341bf84BFc5382aF534df5C7461a;
    address internal constant SAFE_L2_141 = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;
    bytes32 public constant SAFE_150_CODEHASH = 0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f;
    address internal constant SAFE_150 = 0xFf51A5898e281Db6DfC7855790607438dF2ca44b;
    address internal constant SAFE_L2_150 = 0xEdd160fEBBD92E350D4D398fb636302fccd67C7e;
    address internal constant SAFE_FIRST = address(0x1);

    struct Plan {
        address deployer;
        ExchangeAccess.Setup setup;
    }

    // ---------------------------------------------------------------- what the shell script calls

    function run() external returns (address exchange) {
        Plan memory p = readPlan();
        checkPlan(p);
        checkNotDeployed(p.deployer);
        exchange = vm.computeCreateAddress(p.deployer, vm.getNonce(p.deployer));
        explain(p, exchange);
        require(deploy(p) == exchange, "the exchange got another address than expected");
        checkState(p, exchange);
    }

    /// `input` is a file with the data of the transaction that made the exchange, as Arc has it.
    function confirm(address exchange, uint256 firstBlock, bytes32 transaction, string calldata input, string calldata path)
        external
    {
        Plan memory p = readPlan();
        checkPlan(p);
        checkCreation(p, vm.parseBytes(vm.trim(vm.readFile(input))));
        checkState(p, exchange);
        checkFirstBlock(p, exchange, firstBlock);
        console2.log("Read back from Arc: the code, every role, the limits and the first block are as in the settings.");
        console2.log("The deploying wallet has no role and no power.");
        if (vm.exists(path)) return;
        vm.writeJson(recordJson(p, exchange, firstBlock, transaction), path);
        console2.log("Record written:", path);
    }

    function deploy(Plan memory p) public returns (address exchange) {
        vm.startBroadcast(p.deployer);
        exchange = address(new ProbexExchange(p.setup));
        vm.stopBroadcast();
    }

    // ---------------------------------------------------------------- before anything is sent

    function checkPlan(Plan memory p) public view {
        ExchangeAccess.Setup memory s = p.setup;
        require(block.chainid == ARC_MAINNET, "this is not Arc mainnet (chain 5042)");
        require(s.usdc == ARC_USDC, "this is not the USDC of Arc");

        address[7] memory wallets = [p.deployer, s.admin, s.operator, s.proposer, s.arbiter, s.pauser, s.treasury];
        for (uint256 i; i < 7; ++i) {
            require(wallets[i] != address(0), "a wallet is missing");
            require(!_isCompromised(wallets[i]), "a compromised wallet is used");
            require(!_isTestnetWallet(wallets[i]), "a wallet from testnet is used");
            require(wallets[i] != ARC_USDC, "the USDC contract is used as a wallet");
            for (uint256 j; j < i; ++j) {
                // The admin only signs rarely, and the treasury only receives. They may be one Safe.
                bool adminTreasury = j == 1 && i == 6;
                require(adminTreasury || wallets[i] != wallets[j], "one wallet has two roles");
            }
        }
        _requireSafe(s.admin, "admin", p);
        _requireSafe(s.arbiter, "arbiter", p);

        require(s.limits.total <= MOST_TOTAL * 1e6, "the first limits are above 1,000 USDC in total");
        require(s.hardLimits.total <= MOST_TOTAL * 1e6, "the permanent limits are above 1,000 USDC in total");
        require(_ordered(s.limits) && _ordered(s.hardLimits), "limits must go up: order, market, total");
        require(
            s.limits.order <= s.hardLimits.order && s.limits.market <= s.hardLimits.market
                && s.limits.total <= s.hardLimits.total,
            "a first limit is above its permanent limit"
        );
    }

    /// Two open exchanges would split the markets, and a second one by mistake is open. So every contract that the deploying
    /// wallet made before must be an exchange that is paused.
    function checkNotDeployed(address deployer) public view {
        uint256 sent = vm.getNonce(deployer);
        require(sent < 20, "the deploying wallet is not new");
        for (uint256 i; i < sent; ++i) {
            address made = vm.computeCreateAddress(deployer, i);
            require(made.code.length == 0 || _isPaused(made), "the deploying wallet made a contract that is not a paused exchange");
        }
    }

    function _isPaused(address exchange) internal view returns (bool) {
        (bool ok, bytes memory answer) = exchange.staticcall(abi.encodeWithSignature("paused()"));
        return ok && answer.length == 32 && uint256(bytes32(answer)) == 1;
    }

    /// A real Safe that needs at least 2 signatures. No module, because a module acts without signatures. No signer is one
    /// of the wallets that are used every day, or one that must not be used at all.
    function _requireSafe(address safe, string memory name, Plan memory p) internal view {
        require(safe.code.length != 0, string.concat("the ", name, " has no code on Arc: it must be a Safe"));
        address singleton = address(uint160(uint256(vm.load(safe, bytes32(0)))));
        require(
            (safe.codehash == SAFE_141_CODEHASH && (singleton == SAFE_141 || singleton == SAFE_L2_141))
                || (safe.codehash == SAFE_150_CODEHASH && (singleton == SAFE_150 || singleton == SAFE_L2_150)),
            string.concat("the ", name, " is a contract but not a Safe")
        );
        address[] memory owners = ISafeFacts(safe).getOwners();
        require(ISafeFacts(safe).getThreshold() >= 2, string.concat("the ", name, " Safe must need 2 signatures"));
        (address[] memory modules,) = ISafeFacts(safe).getModulesPaginated(SAFE_FIRST, 1);
        require(modules.length == 0, string.concat("the ", name, " Safe has a module"));
        for (uint256 i; i < owners.length; ++i) {
            address o = owners[i];
            require(
                !_isCompromised(o) && !_isTestnetWallet(o) && o != p.deployer && o != p.setup.operator
                    && o != p.setup.proposer && o != p.setup.pauser,
                string.concat("a signer of the ", name, " Safe is used for something else or must not be used")
            );
        }
    }

    /// The two wallets of the incident of 2026-11-20.
    function _isCompromised(address a) internal pure returns (bool) {
        return a == 0x93c55fDC841835fB61b944C6970f334AD4A2A5d6 || a == 0xA53Ad24909d9E5f4eE015b90EAA0fbA5C0B9A9a5;
    }

    /// The wallets of the testnet contracts, whose keys were made for testing.
    function _isTestnetWallet(address a) internal pure returns (bool) {
        return a == 0x6a9daC65A1F05B766D448360EaE885F76391FC8c || a == 0x4c38dC03c3A7cc731e45F3d1AE52FA78095541fb
            || a == 0xB54F8B18c26807411B064Ea336393EdF96013cCc || a == 0x0D7B555b919218430307a0Da2462EC2519D0b16f;
    }

    function _ordered(ExchangeAccess.Limits memory l) internal pure returns (bool) {
        return l.order != 0 && l.order <= l.market && l.market <= l.total;
    }

    // ---------------------------------------------------------------- after it was made

    /// The transaction that made the exchange carried exactly the code built here, with exactly these settings.
    function checkCreation(Plan memory p, bytes memory input) public pure {
        require(keccak256(input) == creationHash(p), "Arc has other code or other settings than this commit");
    }

    function creationHash(Plan memory p) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(type(ProbexExchange).creationCode, abi.encode(p.setup)));
    }

    function checkState(Plan memory p, address exchange) public view {
        ExchangeAccess.Setup memory s = p.setup;
        ProbexExchange ex = ProbexExchange(exchange);
        require(exchange.code.length != 0, "there is no contract at this address");
        require(address(ex.usdc()) == s.usdc, "other USDC");
        require(ex.treasury() == s.treasury && ex.pendingTreasury() == address(0), "other treasury");
        (address nextAdmin,) = ex.pendingDefaultAdmin();
        require(ex.defaultAdmin() == s.admin && nextAdmin == address(0), "other admin");
        require(ex.defaultAdminDelay() == 2 days, "other waiting time for a new admin");

        // Each role: the wallet of the settings has it, and none of the others.
        bytes32[5] memory roles = _roles(ex);
        address[7] memory wallets = [s.admin, s.operator, s.proposer, s.arbiter, s.pauser, p.deployer, s.treasury];
        for (uint256 r; r < 5; ++r) {
            for (uint256 w; w < 7; ++w) {
                require(ex.hasRole(roles[r], wallets[w]) == (wallets[r] == wallets[w]), "a role is with another wallet");
            }
            require(ex.getRoleAdmin(roles[r]) == bytes32(0), "a role has another admin");
        }

        (uint128 order, uint128 market, uint128 total) = ex.limits();
        require(order == s.limits.order && market == s.limits.market && total == s.limits.total, "other limits");
        require(
            ex.hardOrderLimit() == s.hardLimits.order && ex.hardMarketLimit() == s.hardLimits.market
                && ex.hardTotalLimit() == s.hardLimits.total,
            "other permanent limits"
        );
        require(ex.pendingLimitsAt() == 0, "a change of the limits is waiting");
        require(!ex.paused(), "the exchange is paused");
    }

    /// The exchange server reads the history from this block and does not start with another one. Every role was given in it,
    /// so a role for an unknown wallet would show here.
    function checkFirstBlock(Plan memory p, address exchange, uint256 firstBlock) public view {
        ExchangeAccess.Setup memory s = p.setup;
        bytes32[5] memory roles = _roles(ProbexExchange(exchange));
        address[5] memory wallets = [s.admin, s.operator, s.proposer, s.arbiter, s.pauser];
        bytes32[] memory topics = new bytes32[](1);
        topics[0] = keccak256("RoleGranted(bytes32,address,address)");
        VmSafe.EthGetLogs[] memory given = vm.eth_getLogs(firstBlock, firstBlock, exchange, topics);
        require(given.length == 5, "the exchange was not made in this block, or it gave other roles");
        for (uint256 i; i < 5; ++i) {
            require(
                given[i].topics[1] == roles[i] && given[i].topics[2] == bytes32(uint256(uint160(wallets[i]))),
                "a role was given to another wallet"
            );
        }
        topics[0] = ExchangeAccess.TreasuryChanged.selector;
        VmSafe.EthGetLogs[] memory first = vm.eth_getLogs(firstBlock, firstBlock, exchange, topics);
        require(first.length == 1 && first[0].topics[1] == bytes32(0), "the exchange was not made in this block");
    }

    function _roles(ProbexExchange ex) internal view returns (bytes32[5] memory) {
        return [ex.DEFAULT_ADMIN_ROLE(), ex.OPERATOR_ROLE(), ex.PROPOSER_ROLE(), ex.ARBITER_ROLE(), ex.PAUSER_ROLE()];
    }

    // ---------------------------------------------------------------- in words

    function explain(Plan memory p, address exchange) public view {
        ExchangeAccess.Setup memory s = p.setup;
        console2.log("");
        console2.log("THE EXCHANGE:", vm.envOr("EXCHANGE_NAME", string("")));
        console2.log("  Chain              Arc mainnet, 5042");
        console2.log("  Its address        ", exchange);
        console2.log("  Its USDC           ", s.usdc);
        console2.log("  Code and settings  ", vm.toString(creationHash(p)));
        console2.log("");
        console2.log("WHO MAY DO WHAT");
        bool fixedLimits = keccak256(abi.encode(s.limits)) == keccak256(abi.encode(s.hardLimits));
        _say(
            "  Admin              ",
            s.admin,
            fixedLimits ? "changes wallets. A Safe" : "changes wallets, raises limits after 2 days. A Safe"
        );
        _say("  Arbiter            ", s.arbiter, "decides disputed results. A Safe");
        _say("  Proposer           ", s.proposer, "proposes results");
        _say("  Pauser             ", s.pauser, "stops new matches, lowers limits");
        _say("  Operator           ", s.operator, "sends matches. The key of the server");
        _say("  Treasury           ", s.treasury, s.treasury == s.admin ? "gets the fees. The admin Safe" : "gets the fees");
        _say("  Deploying wallet   ", p.deployer, "pays for this step and has no power afterwards");
        console2.log("");
        console2.log("LIMITS IN USDC       one order / one market / all markets");
        console2.log("  From the start     ", _three(s.limits));
        console2.log("  Never more than    ", _three(s.hardLimits));
        console2.log("  The second line can never be changed, by nobody.");
        console2.log("");
        address[3] memory plain = [s.operator, s.proposer, s.pauser];
        for (uint256 i; i < 3; ++i) {
            if (vm.getNonce(plain[i]) == 0) console2.log("NOTE: never used yet, so be sure that you hold its key:", plain[i]);
        }
    }

    function _say(string memory who, address wallet, string memory what) internal pure {
        console2.log(who, wallet, what);
    }

    function _three(ExchangeAccess.Limits memory l) internal pure returns (string memory) {
        return string.concat(
            vm.toString(l.order / 1e6), " / ", vm.toString(l.market / 1e6), " / ", vm.toString(l.total / 1e6)
        );
    }

    // ---------------------------------------------------------------- settings and record

    function readPlan() public view returns (Plan memory p) {
        p.deployer = _wallet("DEPLOYER_ADDRESS");
        ExchangeAccess.Setup memory s = p.setup;
        s.usdc = vm.envAddress("USDC_ADDRESS");
        s.admin = _wallet("ADMIN_SAFE");
        s.arbiter = _wallet("ARBITER_SAFE");
        s.proposer = _wallet("PROPOSER_WALLET");
        s.pauser = _wallet("PAUSER_WALLET");
        s.operator = _wallet("OPERATOR_WALLET");
        s.treasury = _wallet("TREASURY");
        s.limits = ExchangeAccess.Limits(_usdc("LIMIT_ORDER_USDC"), _usdc("LIMIT_MARKET_USDC"), _usdc("LIMIT_TOTAL_USDC"));
        s.hardLimits = ExchangeAccess.Limits(
            _usdc("PERMANENT_ORDER_USDC"), _usdc("PERMANENT_MARKET_USDC"), _usdc("PERMANENT_TOTAL_USDC")
        );
    }

    /// An address with its large and small letters, which catch a typing mistake. All small or all large is refused.
    function _wallet(string memory name) internal view returns (address wallet) {
        string memory text = vm.envString(name);
        wallet = vm.parseAddress(text);
        require(
            keccak256(bytes(vm.toString(wallet))) == keccak256(bytes(text)),
            string.concat(name, " has a typing mistake, or its large and small letters are lost. Copy it again")
        );
    }

    /// Whole USDC, so nobody has to count zeros. A number typed with 6 or 18 decimals is refused here.
    function _usdc(string memory name) internal view returns (uint128) {
        uint256 whole = vm.envUint(name);
        require(whole <= MOST_TOTAL, string.concat(name, " is above 1,000 USDC (write whole USDC, without decimals)"));
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint128(whole * 1e6); // at most 1,000 USDC
    }

    function recordJson(Plan memory p, address exchange, uint256 firstBlock, bytes32 transaction)
        public
        returns (string memory)
    {
        ExchangeAccess.Setup memory s = p.setup;
        string memory w = "wallets";
        vm.serializeAddress(w, "admin", s.admin);
        vm.serializeAddress(w, "arbiter", s.arbiter);
        vm.serializeAddress(w, "proposer", s.proposer);
        vm.serializeAddress(w, "pauser", s.pauser);
        vm.serializeAddress(w, "operator", s.operator);
        vm.serializeAddress(w, "treasury", s.treasury);
        w = vm.serializeAddress(w, "deployer", p.deployer);

        string memory key = "record";
        vm.serializeString(key, "name", vm.envString("EXCHANGE_NAME"));
        vm.serializeString(key, "contract", "ProbexExchange");
        vm.serializeUint(key, "chainId", block.chainid);
        vm.serializeAddress(key, "exchange", exchange);
        vm.serializeUint(key, "firstBlock", firstBlock);
        vm.serializeBytes32(key, "transaction", transaction);
        vm.serializeAddress(key, "usdc", s.usdc);
        vm.serializeString(key, "commit", vm.envString("EXCHANGE_COMMIT"));
        vm.serializeBytes32(key, "creationHash", creationHash(p));
        vm.serializeBytes32(key, "codeHash", exchange.codehash);
        vm.serializeBytes(key, "constructorArguments", abi.encode(s));
        vm.serializeString(key, "firstLimitsUsdc", _three(s.limits));
        vm.serializeString(key, "permanentLimitsUsdc", _three(s.hardLimits));
        return vm.serializeString(key, "wallets", w);
    }
}
