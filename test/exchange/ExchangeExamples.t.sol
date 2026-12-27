// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {ExchangeAccess} from "../../src/contracts/exchange/ExchangeAccess.sol";
import {Order} from "../../src/contracts/exchange/ExchangeTypes.sol";
import {ExchangeBase} from "./ExchangeBase.t.sol";

/// The contract against test/exchange/examples.json, which was written by a separate matcher. The Rust code uses the same file.
contract ExchangeExamplesTest is ExchangeBase {
    function _file() internal view returns (string memory) {
        return vm.readFile("test/exchange/examples.json");
    }

    // Each read needs the whole file. In a call of its own that memory is free again afterwards.
    function readUint(string calldata path) external view returns (uint256) {
        return vm.parseJsonUint(_file(), path);
    }

    function readHash(string calldata path) external view returns (bytes32) {
        return vm.parseJsonBytes32(_file(), path);
    }

    function readBool(string calldata path) external view returns (bool) {
        return vm.parseJsonBool(_file(), path);
    }

    function has(string calldata path) external view returns (bool) {
        return vm.keyExistsJson(_file(), path);
    }

    function _n(string memory path) internal view returns (uint256) {
        return this.readUint(path);
    }

    function testHashesAndTypesAreTheOnesInTheFile() public view {
        assertEq(vm.parseJsonAddress(_file(), ".domain.verifyingContract"), AT);
        assertEq(_n(".domain.chainId"), block.chainid);
        assertEq(ex.MARKET_TYPEHASH(), this.readHash(".typeHashes.Market"));
        assertEq(ex.ORDER_TYPEHASH(), this.readHash(".typeHashes.Order"));
        assertEq(ex.LOT(), _n(".lot"));
        assertEq(terms.termsHash, this.readHash(".market.termsHash"));
        assertEq(terms.cancelTime, _n(".market.cancelTime"));
        assertEq(id, this.readHash(".market.id"));
        for (uint256 i; i < 4; ++i) assertEq(wallets[i], vm.parseJsonAddress(_file(), string.concat(".wallets[", vm.toString(i), "]")));
    }

    function testEveryExampleGivesTheSameFillsFeesAndBalances() public {
        uint256 fills;
        uint256 count;
        for (; this.has(string.concat(".cases[", vm.toString(count), "]")); ++count) {
            uint256 snapshot = vm.snapshotState();
            fills += _play(string.concat(".cases[", vm.toString(count), "]"));
            vm.revertToState(snapshot);
        }
        assertEq(count, 16);
        assertGt(fills, 0);
    }

    function _readOrder(string memory at) internal view returns (Order memory o) {
        o.wallet = wallets[_n(string.concat(at, ".by"))];
        o.marketId = id;
        o.buy = this.readBool(string.concat(at, ".buy"));
        o.yes = this.readBool(string.concat(at, ".yes"));
        o.priceCents = uint8(_n(string.concat(at, ".priceCents")));
        o.amount = uint128(_n(string.concat(at, ".amount")));
        o.maxFeeBps = uint16(_n(string.concat(at, ".maxFeeBps")));
        o.expiry = uint64(_n(string.concat(at, ".expiry")));
        o.epoch = uint64(_n(string.concat(at, ".epoch")));
        o.salt = _n(string.concat(at, ".salt"));
    }

    function _play(string memory at) internal returns (uint256 fills) {
        string memory name = vm.parseJsonString(_file(), string.concat(at, ".name"));
        terms.feeBps = uint16(_n(string.concat(at, ".feeBps")));
        id = ex.marketIdOf(terms);
        assertEq(id, this.readHash(string.concat(at, ".marketId")), name);
        uint128 most = uint128(_n(string.concat(at, ".limit")));
        vm.prank(pauser);
        ex.lowerLimits(ExchangeAccess.Limits(most < 100e6 ? most : 100e6, most, 1_000e6));
        for (uint256 s; this.has(_at(at, ".steps", s)); ++s) {
            string memory step = _at(at, ".steps", s);
            uint256 n;
            while (this.has(_at(step, ".fills", n))) ++n;
            Order memory taker = _readOrder(_at(at, ".orders", s));
            assertEq(ex.hashOrder(taker), this.readHash(string.concat(_at(at, ".orders", s), ".hash")), name);
            assertEq(ex.digestOf(taker), this.readHash(string.concat(_at(at, ".orders", s), ".digest")), name);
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
