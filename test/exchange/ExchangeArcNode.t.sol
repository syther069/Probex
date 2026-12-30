// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ExchangeAccess} from "../../src/contracts/exchange/ExchangeAccess.sol";
import {ExchangeSettlement} from "../../src/contracts/exchange/ExchangeSettlement.sol";
import {Market, Order, Outcome} from "../../src/contracts/exchange/ExchangeTypes.sol";
import {ProbexExchange} from "../../src/contracts/exchange/ProbexExchange.sol";

/// A wallet that does what it is told and says yes to every signature.
contract Actor {
    function go(address to, bytes calldata data) external returns (bool ok, bytes memory out) {
        return to.call(data);
    }

    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        return IERC1271.isValidSignature.selector;
    }

    receive() external payable {
        revert("this wallet takes no plain payments");
    }
}

/// Time cannot pass inside one call, so this moves the times of a market back instead.
contract AgingExchange is ProbexExchange {
    constructor(Setup memory s) ProbexExchange(s) {}

    function age(bytes32 id, uint40 by) external {
        MarketState storage m = _markets[id];
        m.closeTime -= by;
        m.cancelTime -= by;
        if (m.proposedAt != 0) m.proposedAt -= by;
    }
}

contract Bomb {
    constructor(address payable to) payable {
        selfdestruct(to);
    }
}

interface IArcUsdc is IERC20 {
    function blacklist(address who) external;
    function unBlacklist(address who) external;
    function pause() external;
    function unpause() external;
}

/// The whole life of a market in one call. It runs inside Arc's own node.
contract ArcNodeScenes {
    IArcUsdc internal constant USDC = IArcUsdc(0x3600000000000000000000000000000000000000);
    AgingExchange internal ex;
    Actor[6] internal a; // 0 to 3 trade, 4 matches, 5 rules
    Actor internal proposer;
    Actor internal pauser;
    address internal constant TREASURY = address(0x7EA5);
    address internal blacklister;
    address internal usdcPauser;
    Market internal terms;
    bytes32 internal id;
    uint256 internal salt;

    function _open(address blacklister_, address usdcPauser_) internal {
        (blacklister, usdcPauser) = (blacklister_, usdcPauser_);
        for (uint256 i; i < 6; ++i) a[i] = new Actor();
        (proposer, pauser) = (new Actor(), new Actor());
        ExchangeAccess.Limits memory l = ExchangeAccess.Limits(1_000e6, 5_000e6, 5_000e6);
        ex = new AgingExchange(
            ExchangeAccess.Setup(
                address(USDC), address(this), address(a[4]), address(proposer), address(a[5]), address(pauser), TREASURY, l, l
            )
        );
        for (uint256 i; i < 4; ++i) {
            USDC.transfer(address(a[i]), 1_000e6);
            _do(a[i], address(USDC), abi.encodeCall(IERC20.approve, (address(ex), 900e6)));
        }
        uint64 t = uint64(block.timestamp);
        terms = Market(keccak256("arc node"), t + 1 days, t + 1 days, t + 1 days + 5 days, 1 days, 50e6, 100);
        id = ex.marketIdOf(terms);
    }

    function _do(Actor who, address to, bytes memory data) internal {
        (bool ok, bytes memory why) = who.go(to, data);
        if (!ok) {
            assembly {
                revert(add(why, 32), mload(why))
            }
        }
    }

    function _order(uint256 by, bool buy, bool yes, uint8 cents, uint128 tokens) internal returns (Order memory) {
        return Order(address(a[by]), id, buy, yes, cents, tokens, 100, uint64(block.timestamp + 1 days), 0, ++salt);
    }

    function _matchData(Order memory taker, Order[] memory makers) internal view returns (bytes memory) {
        return abi.encodeCall(ex.matchOrders, (terms, taker, "", makers, new bytes[](makers.length)));
    }

    function _match(Order memory taker, Order memory m0) internal {
        Order[] memory list = new Order[](1);
        list[0] = m0;
        _do(a[4], address(ex), _matchData(taker, list));
    }

    function _block(address who, bool on) internal {
        _do(Actor(payable(blacklister)), address(USDC), on ? abi.encodeCall(USDC.blacklist, (who)) : abi.encodeCall(USDC.unBlacklist, (who)));
    }

    function _holds() internal view {
        require(USDC.balanceOf(address(ex)) == ex.owed(), "held is not owed");
        require(address(ex).balance == ex.owed() * 1e12, "native view differs");
    }

    function _propose(Outcome o) internal {
        ex.age(id, 1 days);
        _do(proposer, address(ex), abi.encodeCall(ex.propose, (id, o)));
    }

    function _all() internal view returns (address[] memory list) {
        list = new address[](4);
        for (uint256 i; i < 4; ++i) list[i] = address(a[i]);
    }

    /// A blocked waiting buyer is skipped, a blocked seller is owed, a blocked disputer does not stop the ruling, a blocked
    /// winner does not stop the payout, and all of them get their USDC when they are free again.
    function blockedWallets(address b, address p) external returns (uint256) {
        _open(b, p);
        _match(_order(1, true, false, 60, 100e6), _order(0, true, true, 40, 100e6));
        _holds();
        _block(address(a[2]), true);
        Order[] memory list = new Order[](2);
        (list[0], list[1]) = (_order(2, true, true, 40, 10e6), _order(0, true, true, 40, 10e6));
        _do(a[4], address(ex), _matchData(_order(1, true, false, 60, 10e6), list));
        require(ex.filled(ex.hashOrder(list[0])) == 0 && ex.filled(ex.hashOrder(list[1])) == 10e6, "blocked buyer");
        _holds();
        _block(address(a[2]), false);
        _block(address(a[0]), true);
        _match(_order(2, true, true, 50, 20e6), _order(0, false, true, 50, 20e6));
        require(ex.unpaid(address(a[0])) == 10e6, "blocked seller");
        _holds();
        _propose(Outcome.NO);
        _do(a[3], address(USDC), abi.encodeCall(IERC20.approve, (address(ex), 50e6)));
        _do(a[3], address(ex), abi.encodeCall(ex.dispute, (id)));
        _block(address(a[3]), true);
        ex.age(id, 1 days); // no ruling before the dispute window is over
        _do(a[5], address(ex), abi.encodeCall(ex.rule, (id, Outcome.YES)));
        require(ex.unpaid(address(a[3])) == 50e6, "blocked disputer");
        uint256 before = USDC.balanceOf(address(a[2]));
        ex.payOut(id, _all());
        require(USDC.balanceOf(address(a[2])) == before + 20e6, "the others are paid");
        require(ex.unpaid(address(a[0])) == 10e6 + 90e6, "blocked winner");
        _holds();
        _block(address(a[0]), false);
        _block(address(a[3]), false);
        ex.sendUnpaid(address(a[0]));
        ex.sendUnpaid(address(a[3]));
        ex.sendFees();
        require(ex.owed() == 0 && address(ex).balance == 0, "everything left");
        return 1;
    }

    /// The same while all of USDC is paused, and while the exchange itself is blocked.
    function pausedUsdcAndBlockedExchange(address b, address p) external returns (uint256) {
        _open(b, p);
        _match(_order(1, true, false, 60, 100e6), _order(0, true, true, 40, 100e6));
        _match(_order(1, true, false, 60, 100e6), _order(2, true, true, 40, 100e6));
        _propose(Outcome.YES);
        ex.age(id, 1 days);
        ex.finalize(id);
        address[] memory one = new address[](1);
        one[0] = address(a[0]);
        _do(Actor(payable(usdcPauser)), address(USDC), abi.encodeCall(USDC.pause, ()));
        ex.payOut(id, one);
        require(ex.unpaid(address(a[0])) == 100e6, "owed while USDC is paused");
        _do(Actor(payable(usdcPauser)), address(USDC), abi.encodeCall(USDC.unpause, ()));
        _block(address(ex), true);
        ex.payOut(id, _all());
        require(ex.unpaid(address(a[2])) == 100e6, "owed while the exchange is blocked");
        _holds();
        _block(address(ex), false);
        ex.sendUnpaid(address(a[0]));
        ex.sendUnpaid(address(a[2]));
        ex.sendFees();
        require(address(ex).balance == 0, "everything left");
        return 1;
    }

    /// Plain payments are refused, forced ones only add to what is held, also amounts too small for 6 decimals.
    function forcedUsdc(address b, address p) external returns (uint256) {
        _open(b, p);
        (bool ok,) = address(ex).call{value: 1 ether}("");
        require(!ok, "a plain payment");
        new Bomb{value: 1}(payable(address(ex)));
        new Bomb{value: 1.0000005 ether}(payable(address(ex)));
        _match(_order(1, true, false, 60, 100e6), _order(0, true, true, 40, 100e6));
        require(address(ex).balance == ex.owed() * 1e12 + 1.0000005 ether + 1, "held");
        _do(a[0], address(USDC), abi.encodeCall(IERC20.transfer, (address(a[1]), 60e6 + 900e6)));
        _propose(Outcome.CANCELLED);
        ex.age(id, 1 days);
        ex.finalize(id);
        ex.payOut(id, _all());
        ex.sendFees();
        require(ex.owed() == 0 && address(ex).balance == 1.0000005 ether + 1, "only the forced part stays");
        return 1;
    }

    /// Calls with this much gas, reports what it did, and undoes it.
    function _try(bytes calldata data, address from, uint256 gasLimit, bytes32[] calldata orders, address[] calldata watch) external {
        (bool worked,) = address(from).call{gas: gasLimit}(data);
        uint256 fills;
        for (uint256 i; i < orders.length; ++i) if (ex.filled(orders[i]) != 0) ++fills;
        if (orders.length != 0) worked = fills != 0;
        bool bad = worked && fills != orders.length;
        for (uint256 i; i < watch.length; ++i) if (ex.unpaid(watch[i]) != 0) bad = true;
        bytes memory out = abi.encode(worked, bad);
        assembly {
            revert(add(out, 32), mload(out))
        }
    }

    function _scan(bytes memory data, address from, bytes32[] memory orders, address[] memory watch, uint256 g, uint256 most, uint256 step)
        private
        returns (uint256 worked, uint256 failed)
    {
        for (; g <= most; g += step) {
            (, bytes memory out) = address(this).call(abi.encodeCall(this._try, (data, from, g, orders, watch)));
            (bool ok, bool bad) = abi.decode(out, (bool, bool));
            require(!bad, "held back or skipped for lack of gas");
            if (ok) ++worked;
            else ++failed;
        }
        require(worked != 0 && failed != 0, "the scan missed the edge");
    }

    /// Whatever gas is given: every waiting order is filled or everything reverts.
    function gasNeverSkipsAnOrder(address b, address p) external returns (uint256 worked, uint256 failed) {
        _open(b, p);
        Order[] memory list = new Order[](2);
        (list[0], list[1]) = (_order(0, true, true, 40, 10e6), _order(2, true, true, 40, 10e6));
        bytes32[] memory orders = new bytes32[](2);
        (orders[0], orders[1]) = (ex.hashOrder(list[0]), ex.hashOrder(list[1]));
        bytes memory data = abi.encodeCall(Actor.go, (address(ex), _matchData(_order(1, true, false, 60, 20e6), list)));
        return _scan(data, address(a[4]), orders, new address[](0), 200_000, 1_000_000, 25_000);
    }

    /// Whatever gas is given: a payout is made or everything reverts, and nothing is held back.
    function gasNeverHoldsAPayment(address b, address p) external returns (uint256 worked, uint256 failed) {
        _open(b, p);
        _match(_order(1, true, false, 60, 10e6), _order(0, true, true, 40, 10e6));
        _match(_order(1, true, false, 60, 10e6), _order(2, true, true, 40, 10e6));
        _propose(Outcome.YES);
        ex.age(id, 1 days);
        ex.finalize(id);
        address[] memory who = new address[](2);
        (who[0], who[1]) = (address(a[0]), address(a[2]));
        return _scan(abi.encodeCall(ex.payOut, (id, who)), address(ex), new bytes32[](0), who, 30_000, 230_000, 1_500);
    }

    /// Gas of a refused payment when 5,000,000 are given, and of one more wallet in a payout.
    function gasNumbers(address b, address p) external returns (uint256 refusedTo, uint256 refusedFrom, uint256 payout) {
        _open(b, p);
        _match(_order(1, true, false, 60, 100e6), _order(0, true, true, 40, 100e6));
        _match(_order(3, true, false, 60, 100e6), _order(2, true, true, 40, 100e6));
        _block(address(a[3]), true);
        uint256 g = gasleft();
        try USDC.transfer{gas: 5_000_000}(address(a[3]), 1) {
            revert("not refused");
        } catch {}
        refusedTo = g - gasleft();
        g = gasleft();
        (bool ok,) = a[4].go{gas: 5_000_000}(address(USDC), abi.encodeCall(IERC20.transferFrom, (address(a[3]), address(ex), 1)));
        require(!ok, "not refused");
        refusedFrom = g - gasleft();
        _propose(Outcome.CANCELLED);
        ex.age(id, 1 days);
        ex.finalize(id);
        g = gasleft();
        ex.payOut(id, _all());
        payout = g - gasleft();
    }
}

/// Runs only when ARC_MAINNET_RPC_URL is set. The fork test uses stand-ins for Arc's precompiles; here the contract runs
/// inside Arc's own node, with the real USDC and the real precompiles, in an eth_call on replaced state. Nothing is signed or
/// sent:
///   ARC_MAINNET_RPC_URL=https://rpc.mainnet.arc.io forge test --match-path test/exchange/ExchangeArcNode.t.sol
contract ExchangeArcNodeTest is Test {
    string internal rpc;

    function setUp() public {
        rpc = vm.envOr("ARC_MAINNET_RPC_URL", string(""));
    }

    function _word(string memory signature) internal returns (address) {
        return abi.decode(_call('"0x3600000000000000000000000000000000000000"', abi.encodeWithSignature(signature), "{}"), (address));
    }

    function _call(string memory to, bytes memory data, string memory state) internal returns (bytes memory) {
        bytes memory raw = vm.rpc(
            rpc, "eth_call",
            string.concat('[{"to":', to, ',"gas":"0x1c9c380","data":"', vm.toString(data), '"},"latest",', state, "]")
        );
        return raw;
    }

    function _scene(bytes4 which) internal returns (bytes memory) {
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return "";
        }
        address b = _word("blacklister()");
        address p = _word("pauser()");
        string memory actor = string.concat('":{"code":"', vm.toString(type(Actor).runtimeCode), '"}');
        string memory state = string.concat(
            '{"0x00000000000000000000000000000000005ce4e5":{"balance":"0x21e19e0c9bab2400000","code":"',
            vm.toString(type(ArcNodeScenes).runtimeCode), '"},"', vm.toString(b), actor, ',"', vm.toString(p), actor, "}"
        );
        return _call('"0x00000000000000000000000000000000005ce4e5"', abi.encodeWithSelector(which, b, p), state);
    }

    function testBlockedWalletsOnArcItself() public {
        assertEq(abi.decode(_scene(ArcNodeScenes.blockedWallets.selector), (uint256)), 1);
    }

    function testPausedUsdcAndABlockedExchangeOnArcItself() public {
        assertEq(abi.decode(_scene(ArcNodeScenes.pausedUsdcAndBlockedExchange.selector), (uint256)), 1);
    }

    function testForcedUsdcOnArcItself() public {
        assertEq(abi.decode(_scene(ArcNodeScenes.forcedUsdc.selector), (uint256)), 1);
    }

    function testTooLittleGasNeverSkipsAnOrderOnArcItself() public {
        _scene(ArcNodeScenes.gasNeverSkipsAnOrder.selector);
    }

    function testTooLittleGasNeverHoldsAPaymentOnArcItself() public {
        _scene(ArcNodeScenes.gasNeverHoldsAPayment.selector);
    }

    function testARefusedPaymentUsesLittleGasOnArcItself() public {
        (uint256 to, uint256 from, uint256 payout) = abi.decode(_scene(ArcNodeScenes.gasNumbers.selector), (uint256, uint256, uint256));
        emit log_named_uint("refused transfer to a blocked wallet", to);
        emit log_named_uint("refused transfer from a blocked wallet", from);
        emit log_named_uint("payout of 4 wallets, one blocked", payout);
        assertLt(to, 200_000);
        assertLt(from, 200_000);
    }
}
