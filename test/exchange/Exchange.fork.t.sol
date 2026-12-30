// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ExchangeSettlement} from "../../src/contracts/exchange/ExchangeSettlement.sol";
import {Market, Order, Outcome} from "../../src/contracts/exchange/ExchangeTypes.sol";
import {ProbexExchange} from "../../src/contracts/exchange/ProbexExchange.sol";
import {ExchangeBase, TestUsdc} from "./ExchangeBase.t.sol";

/// Plain Foundry has no Arc precompiles. These two stand in for them on the local fork, so Arc's real USDC code runs.
/// measure-gas.mjs then repeats the steps on Arc's own node, with the real ones.
contract NativeCoinAuthority {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant CONTROL = 0x1800000000000000000000000000000000000001;

    function transfer(address from, address to, uint256 amount) external returns (bool) {
        require(msg.sender == 0x3600000000000000000000000000000000000000, "cannot transfer");
        require(!NativeCoinControl(CONTROL).isBlocklisted(from) && !NativeCoinControl(CONTROL).isBlocklisted(to), "Blocked address");
        vm.deal(from, from.balance - amount);
        vm.deal(to, to.balance + amount);
        return true;
    }
}

contract NativeCoinControl {
    uint256 private a;
    uint256 private b;
    mapping(address => uint256) private blocked;

    function isBlocklisted(address account) external view returns (bool) {
        return blocked[account] != 0;
    }
}

interface IUsdcPermit {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function nonces(address owner) external view returns (uint256);
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external;
}

/// Runs only when ARC_MAINNET_RPC_URL is set, on a local copy of Arc mainnet. Nothing is sent to Arc:
///   ARC_MAINNET_RPC_URL=https://rpc.mainnet.arc.io forge test --match-path test/exchange/Exchange.fork.t.sol
contract ExchangeForkTest is ExchangeBase {
    address internal constant ARC_USDC = 0x3600000000000000000000000000000000000000;
    address internal constant CONTROL = 0x1800000000000000000000000000000000000001;
    uint256 internal constant CROWD = 60;
    bool internal on;
    uint256 internal t0;

    function setUp() public override {
        string memory rpc = vm.envOr("ARC_MAINNET_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return;
        on = true;
        vm.createSelectFork(rpc);
        assertEq(block.chainid, 5042);
        vm.etch(0x1800000000000000000000000000000000000000, type(NativeCoinAuthority).runtimeCode);
        vm.etch(CONTROL, type(NativeCoinControl).runtimeCode);
        vm.allowCheatcodes(0x1800000000000000000000000000000000000000);
        usdc = TestUsdc(ARC_USDC);
        t0 = block.timestamp;
        ex = new ProbexExchange(_setup());
        for (uint256 i; i < 4; ++i) {
            // Small keys are known to everybody, and somebody has put code on their real addresses.
            keys[i] = uint256(keccak256(abi.encode("fork wallet", i)));
            wallets[i] = vm.addr(keys[i]);
            _fund(wallets[i]);
        }
        terms = _terms("fork market");
        terms.tradingEnds = uint64(t0 + 1 days);
        terms.closeTime = uint64(t0 + 25 hours);
        terms.cancelTime = uint64(t0 + 25 hours + 5 days + 2 hours);
        id = ex.marketIdOf(terms);
    }

    modifier onFork() {
        if (!on) {
            vm.skip(true);
            return;
        }
        _;
    }

    function _fund(address who) internal {
        vm.deal(who, 1_000 ether); // on Arc this is 1,000 USDC: one balance with two views
        assertEq(usdc.balanceOf(who), 1_000 * USDC);
        vm.prank(who);
        usdc.approve(address(ex), 500 * USDC);
    }

    function _block(address who, bool value) internal {
        vm.store(CONTROL, keccak256(abi.encode(who, uint256(2))), bytes32(uint256(value ? 1 : 0)));
    }

    function _o(uint256 by, bool buy, bool yes, uint8 price, uint256 tokens) internal returns (Order memory o) {
        o = _order(by, buy, yes, price, tokens);
        o.expiry = uint64(t0 + 1 days);
    }

    function _holds() internal view {
        assertEq(usdc.balanceOf(address(ex)), ex.owed());
        assertEq(address(ex).balance, ex.owed() * 1e12);
    }

    function testTradesSettlesAndPaysWithArcsRealUsdc() public onFork {
        _match(_o(1, BUY, NO, 60, 10 * TOKEN), _o(0, BUY, YES, 40, 10 * TOKEN));
        _holds();
        _match(_o(2, BUY, YES, 55, 4 * TOKEN), _o(0, SELL, YES, 50, 4 * TOKEN));
        _holds();
        // A blocked waiting wallet is skipped, a blocked seller's money is kept.
        _block(wallets[3], true);
        Order memory good = _o(0, BUY, YES, 45, TOKEN);
        _match(_o(1, BUY, NO, 60, TOKEN), _two(_o(3, BUY, YES, 45, TOKEN), good));
        assertEq(ex.filled(ex.hashOrder(good)), TOKEN);
        _holds();
        vm.warp(terms.closeTime);
        vm.prank(proposer);
        ex.propose(id, Outcome.NO);
        vm.startPrank(wallets[2]);
        usdc.approve(address(ex), 50 * USDC);
        ex.dispute(id);
        vm.stopPrank();
        vm.warp(terms.closeTime + terms.disputeWindow);
        vm.prank(arbiter);
        ex.rule(id, Outcome.YES);
        _block(wallets[0], true);
        uint256 before = _money(2);
        _payAll();
        assertEq(_money(2), before + 4 * USDC);
        assertEq(ex.unpaid(wallets[0]), 7 * USDC);
        _holds();
        _block(wallets[0], false);
        ex.sendUnpaid(wallets[0]);
        ex.sendFees();
        assertEq(ex.owed(), 0);
        assertEq(usdc.balanceOf(address(ex)), 0);
    }

    function testAnApprovalCanBeAFreeSignature() public onFork {
        address who = wallets[0];
        vm.prank(who);
        usdc.approve(address(ex), 0);
        IUsdcPermit p = IUsdcPermit(ARC_USDC);
        bytes32 hash = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"), who,
                address(ex), 100 * USDC, p.nonces(who), block.timestamp
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(keys[0], keccak256(abi.encodePacked("\x19\x01", p.DOMAIN_SEPARATOR(), hash)));
        p.permit(who, address(ex), 100 * USDC, block.timestamp, v, r, s);
        assertEq(usdc.allowance(who, address(ex)), 100 * USDC);
        _match(_o(1, BUY, NO, 60, TOKEN), _o(0, BUY, YES, 40, TOKEN));
        assertEq(usdc.allowance(who, address(ex)), 100 * USDC - 400_000);
    }

    function testUsdcSentByMistakeOnlyAddsToWhatIsHeld() public onFork {
        vm.prank(wallets[0]);
        usdc.transfer(address(ex), 5 * USDC);
        vm.prank(wallets[0]);
        (bool ok,) = address(ex).call{value: 1 ether}("");
        assertFalse(ok, "a plain transfer is refused");
        _match(_o(1, BUY, NO, 60, TOKEN), _o(0, BUY, YES, 40, TOKEN));
        assertEq(usdc.balanceOf(address(ex)), ex.owed() + 5 * USDC);
    }

    // ---------------------------------------------------------------- input of measure-gas.mjs

    uint256 private count;
    string private steps;
    address[] private crowd;

    /// The state right before a call, and the call.
    function _save(string memory name, address from, bytes memory data) private {
        string memory n = vm.toString(count);
        vm.dumpState(string.concat("deployments/dry-run/exchange-", n, ".json"));
        steps = string.concat(
            steps, count++ == 0 ? "" : ",\n", '{"name":"', name, '","from":"', vm.toString(from), '","time":', vm.toString(block.timestamp),
            ',"data":"', vm.toString(data), '"}'
        );
        vm.prank(from);
        (bool ok, bytes memory why) = address(ex).call(data);
        require(ok, string.concat(name, vm.toString(why)));
    }

    function _saveMatch(string memory name, Order memory taker, Order[] memory makers) private {
        _save(name, operator, abi.encodeCall(ex.matchOrders, (terms, taker, _signAny(taker), makers, _signEach(makers))));
    }

    function _signAny(Order memory o) private view returns (bytes memory) {
        uint256 k;
        for (uint256 i; i < 4; ++i) if (wallets[i] == o.wallet) k = keys[i];
        for (uint256 i; k == 0 && i < crowd.length; ++i) if (crowd[i] == o.wallet) k = _crowdKey(i);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(k, ex.digestOf(o));
        return abi.encodePacked(r, s, v);
    }

    function _signEach(Order[] memory list) private view returns (bytes[] memory out) {
        out = new bytes[](list.length);
        for (uint256 i; i < list.length; ++i) out[i] = _signAny(list[i]);
    }

    function _crowdKey(uint256 i) private pure returns (uint256) {
        return uint256(keccak256(abi.encode("fork crowd", i)));
    }

    /// `n` waiting YES buys at 50 of wallets that never traded here.
    function _fresh(uint256 n) private returns (Order[] memory list) {
        list = new Order[](n);
        for (uint256 i; i < n; ++i) {
            address who = vm.addr(_crowdKey(crowd.length));
            crowd.push(who);
            _fund(who);
            list[i] = _o(0, BUY, YES, 50, 2 * TOKEN);
            list[i].wallet = who;
        }
    }

    function testSaveStepsForTheGasMeasurement() public onFork {
        if (!vm.envOr("EXCHANGE_GAS_STEPS", false)) return;
        // The saved state holds only what this test has read, so read what setUp wrote.
        ex.limits();
        ex.treasury();
        ex.hasRole(ex.OPERATOR_ROLE(), operator);
        ex.hasRole(ex.PROPOSER_ROLE(), proposer);
        ex.hasRole(ex.ARBITER_ROLE(), arbiter);
        for (uint256 i; i < 4; ++i) {
            usdc.allowance(wallets[i], address(ex));
            _money(i);
        }
        _saveMatch("first match of a market", _o(1, BUY, NO, 60, 10 * TOKEN), _one(_o(0, BUY, YES, 40, 10 * TOKEN)));
        _saveMatch("later match, two wallets that hold tokens", _o(1, BUY, NO, 60, 10 * TOKEN), _one(_o(0, BUY, YES, 40, 10 * TOKEN)));
        _saveMatch("later match, two new wallets", _o(3, BUY, NO, 60, 10 * TOKEN), _one(_o(2, BUY, YES, 40, 10 * TOKEN)));
        _saveMatch("sale to a waiting buy", _o(0, SELL, YES, 40, TOKEN), _one(_o(2, BUY, YES, 40, TOKEN)));
        _saveMatch("one order meets 5 waiting ones", _o(1, BUY, NO, 50, 10 * TOKEN), _fresh(5));
        _saveMatch("one order meets 10 waiting ones", _o(1, BUY, NO, 50, 20 * TOKEN), _fresh(10));
        while (crowd.length < CROWD) _callMatch(_o(1, BUY, NO, 50, 30 * TOKEN), _fresh(15));
        _callMatch(_o(0, BUY, NO, 60, TOKEN), _one(_o(2, BUY, YES, 40, TOKEN)));
        _save("merge a pair", wallets[0], abi.encodeCall(ex.merge, (id, uint128(TOKEN))));
        _save("cancel an order", wallets[0], abi.encodeCall(ex.cancelOrder, (_o(0, BUY, YES, 40, TOKEN))));
        vm.warp(terms.closeTime);
        _save("propose", proposer, abi.encodeCall(ex.propose, (id, Outcome.NO)));
        uint256 s = vm.snapshotState();
        _save("dispute", wallets[3], abi.encodeCall(ex.dispute, (id)));
        vm.warp(block.timestamp + terms.disputeWindow);
        _save("ruling", arbiter, abi.encodeCall(ex.rule, (id, Outcome.YES)));
        uint256 keep = count;
        string memory soFar = steps;
        vm.revertToState(s);
        (count, steps) = (keep, soFar);
        vm.warp(block.timestamp + terms.disputeWindow);
        // Everybody in the crowd holds YES, so let YES win: the proposal is replaced by a dispute and a ruling.
        vm.warp(block.timestamp - 1);
        vm.prank(wallets[3]);
        ex.dispute(id);
        vm.warp(block.timestamp + 1);
        vm.prank(arbiter);
        ex.rule(id, Outcome.YES);
        address[] memory some = new address[](10);
        for (uint256 i; i < 10; ++i) some[i] = crowd[i];
        _save("pay 10 winners", operator, abi.encodeCall(ex.payOut, (id, some)));
        some = new address[](50);
        for (uint256 i; i < 50; ++i) some[i] = crowd[10 + i];
        _save("pay 50 winners", operator, abi.encodeCall(ex.payOut, (id, some)));
        _save("send the fees", operator, abi.encodeCall(ex.sendFees, ()));
        vm.writeFile(
            "deployments/dry-run/exchange-steps.json",
            string.concat(
                '{"exchange":"', vm.toString(address(ex)), '","create":"',
                vm.toString(abi.encodePacked(type(ProbexExchange).creationCode, abi.encode(_setup()))), '","steps":[', steps, "]}"
            )
        );
    }

    function _callMatch(Order memory taker, Order[] memory makers) private {
        bytes memory sig = _signAny(taker);
        bytes[] memory sigs = _signEach(makers);
        vm.prank(operator);
        ex.matchOrders(terms, taker, sig, makers, sigs);
    }
}
