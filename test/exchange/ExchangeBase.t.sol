// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ExchangeAccess} from "../../src/contracts/exchange/ExchangeAccess.sol";
import {ExchangeSettlement} from "../../src/contracts/exchange/ExchangeSettlement.sol";
import {Market, Order, Outcome, Refusal, Status} from "../../src/contracts/exchange/ExchangeTypes.sol";
import {ProbexExchange} from "../../src/contracts/exchange/ProbexExchange.sol";

/// USDC as far as the exchange can see it: 6 decimals, refuses blocked addresses, and can call somebody back on demand.
contract TestUsdc is ERC20 {
    mapping(address => bool) public blocked;
    address public hook;
    bytes public hookData;
    bool public hookOk;
    address public slow;
    uint256 public slowGas;

    constructor() ERC20("USDC", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setBlocked(address who, bool value) external {
        blocked[who] = value;
    }

    function setHook(address target, bytes calldata data) external {
        (hook, hookData, hookOk) = (target, data, false);
    }

    /// Transfers from or to `who` use this much gas first.
    function setSlow(address who, uint256 amount) external {
        (slow, slowGas) = (who, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!blocked[from] && !blocked[to] && !blocked[msg.sender], "Blocked address");
        if (slowGas != 0 && (from == slow || to == slow)) {
            uint256 start = gasleft();
            while (start - gasleft() < slowGas) {}
        }
        super._update(from, to, value);
        if (hook != address(0)) {
            address target = hook;
            hook = address(0);
            (hookOk,) = target.call(hookData);
        }
    }
}

/// Fixed wallets, one market and helpers. The exchange sits at the address the example file was made for.
abstract contract ExchangeBase is Test {
    address internal constant AT = 0x1000000000000000000000000000000000000e5C;
    uint256 internal constant START = 1_800_000_000;
    uint256 internal constant USDC = 1e6;
    uint256 internal constant TOKEN = 1e6;
    bool internal constant BUY = true;
    bool internal constant SELL = false;
    bool internal constant YES = true;
    bool internal constant NO = false;

    TestUsdc internal usdc;
    ProbexExchange internal ex;
    address internal admin = makeAddr("admin");
    address internal operator = makeAddr("operator");
    address internal proposer = makeAddr("proposer");
    address internal arbiter = makeAddr("arbiter");
    address internal pauser = makeAddr("pauser");
    address internal treasury = makeAddr("treasury");

    uint256[4] internal keys = [uint256(1001), 1002, 1003, 1004];
    address[4] internal wallets;
    Market internal terms;
    bytes32 internal id;
    uint256 internal salt;

    function setUp() public virtual {
        vm.chainId(5042);
        vm.warp(START);
        usdc = new TestUsdc();
        deployCodeTo("ProbexExchange.sol:ProbexExchange", abi.encode(_setup()), AT);
        ex = ProbexExchange(AT);
        for (uint256 i; i < 4; ++i) {
            wallets[i] = vm.addr(keys[i]);
            usdc.mint(wallets[i], 1_000 * USDC);
            vm.prank(wallets[i]);
            usdc.approve(AT, type(uint256).max);
        }
        terms = _terms("example market");
        id = ex.marketIdOf(terms);
    }

    function _setup() internal view returns (ExchangeAccess.Setup memory s) {
        s.usdc = address(usdc);
        (s.admin, s.operator, s.proposer, s.arbiter, s.pauser, s.treasury) =
            (admin, operator, proposer, arbiter, pauser, treasury);
        s.limits = ExchangeAccess.Limits(100e6, 1_000e6, 1_000e6);
        s.hardLimits = ExchangeAccess.Limits(500e6, 5_000e6, 50_000e6);
    }

    function _terms(string memory name) internal pure returns (Market memory t) {
        t.termsHash = keccak256(bytes(name));
        t.tradingEnds = uint64(START + 1 days);
        t.closeTime = uint64(START + 25 hours);
        t.cancelTime = uint64(START + 25 hours + 5 days + 2 hours);
        t.disputeWindow = 24 hours;
        t.bond = 50e6;
        t.feeBps = 50;
    }

    function _order(uint256 by, bool buy, bool yes, uint8 price, uint256 tokens) internal returns (Order memory o) {
        o.wallet = wallets[by];
        o.marketId = id;
        o.buy = buy;
        o.yes = yes;
        o.priceCents = price;
        o.amount = uint128(tokens);
        o.maxFeeBps = 50;
        o.expiry = uint64(START + 1 days);
        o.salt = ++salt;
    }

    function _keyOf(address wallet) internal view returns (uint256) {
        for (uint256 i; i < 4; ++i) if (wallets[i] == wallet) return keys[i];
        revert("no key");
    }

    function _sign(Order memory o) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(_keyOf(o.wallet), ex.digestOf(o));
        return abi.encodePacked(r, s, v);
    }

    function _signAll(Order[] memory list) internal view returns (bytes[] memory out) {
        out = new bytes[](list.length);
        for (uint256 i; i < list.length; ++i) out[i] = _sign(list[i]);
    }

    function _one(Order memory a) internal pure returns (Order[] memory out) {
        out = new Order[](1);
        out[0] = a;
    }

    function _two(Order memory a, Order memory b) internal pure returns (Order[] memory out) {
        out = new Order[](2);
        (out[0], out[1]) = (a, b);
    }

    function _match(Order memory taker, Order[] memory makers) internal {
        bytes memory sig = _sign(taker);
        bytes[] memory sigs = _signAll(makers);
        vm.prank(operator);
        ex.matchOrders(terms, taker, sig, makers, sigs);
    }

    function _match(Order memory taker, Order memory maker) internal {
        _match(taker, _one(maker));
    }

    /// The same, but the next call is expected to revert.
    function _refused(Order memory taker, Order[] memory makers, bytes memory why) internal {
        bytes memory sig = _sign(taker);
        bytes[] memory sigs = _signAll(makers);
        vm.expectRevert(why);
        vm.prank(operator);
        ex.matchOrders(terms, taker, sig, makers, sigs);
    }

    function _reason(Refusal r) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(ProbexExchange.OrderRefused.selector, r);
    }

    /// 0 holds `tokens` YES and 1 holds as many NO.
    function _pairs(uint256 tokens) internal {
        _match(_order(1, BUY, NO, 60, tokens), _order(0, BUY, YES, 40, tokens));
    }

    function _held(uint256 who) internal view returns (uint256 yes, uint256 no) {
        (yes, no) = ex.positions(id, wallets[who]);
    }

    function _money(uint256 who) internal view returns (uint256) {
        return usdc.balanceOf(wallets[who]);
    }

    function _exact() internal view {
        assertEq(usdc.balanceOf(AT), ex.owed(), "USDC held is not what is owed");
    }

    /// Proposes and makes final without a dispute.
    function _result(Outcome o) internal {
        vm.warp(terms.closeTime);
        vm.prank(proposer);
        ex.propose(id, o);
        vm.warp(block.timestamp + terms.disputeWindow);
        ex.finalize(id);
    }

    function _payAll() internal {
        address[] memory all = new address[](4);
        for (uint256 i; i < 4; ++i) all[i] = wallets[i];
        ex.payOut(id, all);
    }
}
