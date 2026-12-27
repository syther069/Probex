// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {ExchangeAccess} from "../../src/contracts/exchange/ExchangeAccess.sol";
import {Order} from "../../src/contracts/exchange/ExchangeTypes.sol";
import {ExchangeBase} from "./ExchangeBase.t.sol";

/// The contract against test/exchange/examples.json, which was written by a separate matcher. The Rust code uses the same file.
contract ExchangeExamplesTest is ExchangeBase {
    string internal json;

    function setUp() public override {
        super.setUp();
        json = vm.readFile("test/exchange/examples.json");
    }

    function _n(string memory path) internal view returns (uint256) {
        return vm.parseJsonUint(json, path);
    }

    function testHashesAndTypesAreTheOnesInTheFile() public view {
        assertEq(vm.parseJsonAddress(json, ".domain.verifyingContract"), AT);
        assertEq(_n(".domain.chainId"), block.chainid);
        assertEq(ex.MARKET_TYPEHASH(), vm.parseJsonBytes32(json, ".typeHashes.Market"));
        assertEq(ex.ORDER_TYPEHASH(), vm.parseJsonBytes32(json, ".typeHashes.Order"));
        assertEq(ex.LOT(), _n(".lot"));
        assertEq(terms.termsHash, vm.parseJsonBytes32(json, ".market.termsHash"));
        assertEq(terms.cancelTime, _n(".market.cancelTime"));
        assertEq(id, vm.parseJsonBytes32(json, ".market.id"));
        for (uint256 i; i < 4; ++i) assertEq(wallets[i], vm.parseJsonAddress(json, string.concat(".wallets[", vm.toString(i), "]")));
    }

    function testEveryExampleGivesTheSameFillsFeesAndBalances() public {
        uint256 fills;
        uint256 count;
        for (; vm.keyExistsJson(json, string.concat(".cases[", vm.toString(count), "]")); ++count) {
            uint256 snapshot = vm.snapshotState();
            fills += _play(string.concat(".cases[", vm.toString(count), "]"));
            vm.revertToState(snapshot);
        }
        assertEq(count, 11);
        assertGt(fills, 0);
    }

    function _readOrder(string memory at) internal view returns (Order memory o) {
        o.wallet = wallets[_n(string.concat(at, ".by"))];
        o.marketId = id;
        o.buy = vm.parseJsonBool(json, string.concat(at, ".buy"));
        o.yes = vm.parseJsonBool(json, string.concat(at, ".yes"));
        o.priceCents = uint8(_n(string.concat(at, ".priceCents")));
        o.amount = uint128(_n(string.concat(at, ".amount")));
        o.maxFeeBps = uint16(_n(string.concat(at, ".maxFeeBps")));
        o.expiry = uint64(_n(string.concat(at, ".expiry")));
        o.epoch = uint64(_n(string.concat(at, ".epoch")));
        o.salt = _n(string.concat(at, ".salt"));
    }

    function _play(string memory at) internal returns (uint256 fills) {
        string memory name = vm.parseJsonString(json, string.concat(at, ".name"));
        uint128 most = uint128(_n(string.concat(at, ".limit")));
        vm.prank(pauser);
        ex.lowerLimits(ExchangeAccess.Limits(most < 100e6 ? most : 100e6, most, 1_000e6));
        for (uint256 s; vm.keyExistsJson(json, _at(at, ".steps", s)); ++s) {
            string memory step = _at(at, ".steps", s);
            uint256 n;
            while (vm.keyExistsJson(json, _at(step, ".fills", n))) ++n;
            Order memory taker = _readOrder(_at(at, ".orders", s));
            assertEq(ex.hashOrder(taker), vm.parseJsonBytes32(json, string.concat(_at(at, ".orders", s), ".hash")), name);
            assertEq(ex.digestOf(taker), vm.parseJsonBytes32(json, string.concat(_at(at, ".orders", s), ".digest")), name);
            if (n == 0) continue;
            Order[] memory makers = new Order[](n);
            uint256[] memory before = new uint256[](n);
            for (uint256 i; i < n; ++i) {
                makers[i] = _readOrder(_at(at, ".orders", _n(string.concat(_at(step, ".fills", i), ".maker"))));
                before[i] = ex.filled(ex.hashOrder(makers[i]));
            }
            uint256 fees = ex.feesOwed();
            _match(taker, makers);
            for (uint256 i; i < n; ++i) {
                string memory f = _at(step, ".fills", i);
                assertEq(ex.filled(ex.hashOrder(makers[i])) - before[i], _n(string.concat(f, ".amount")), name);
                fees += _n(string.concat(f, ".fee"));
            }
            assertEq(ex.feesOwed(), fees, name);
            _exact();
            fills += n;
        }
        for (uint256 i; i < 4; ++i) {
            (uint256 yes, uint256 no) = _held(i);
            assertEq(_money(i), _n(_at(string.concat(at, ".end"), ".usdc", i)), name);
            assertEq(yes, _n(_at(string.concat(at, ".end"), ".yes", i)), name);
            assertEq(no, _n(_at(string.concat(at, ".end"), ".no", i)), name);
        }
        assertEq(ex.totalLocked(), _n(string.concat(at, ".end.pairs")), name);
        assertEq(ex.feesOwed(), _n(string.concat(at, ".end.fees")), name);
    }

    function _at(string memory base, string memory list, uint256 i) internal pure returns (string memory) {
        return string.concat(base, list, "[", vm.toString(i), "]");
    }
}
