// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {MarketState} from "../../src/contracts/v3/ProbexTypesV3.sol";
import {ProbexFactoryV3} from "../../src/contracts/v3/ProbexFactoryV3.sol";
import {ProbexMarketV3} from "../../src/contracts/v3/ProbexMarketV3.sol";
import {SettlementFixtureV3} from "./ProbexSettlementOracleV3.t.sol";

/// The V3 fixes on top of V2.1 (mainnet plan 6.5). One section per fix.
contract ProbexV3FixesTest is SettlementFixtureV3 {
    bytes32 constant REASON = keccak256("venue settled early: https://example.test/market/1");

    function setUp() public {
        _deploy();
    }

    function _one(address market) private pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = market;
    }

    function _reason(bytes32 reason) private pure returns (bytes32[] memory list) {
        list = new bytes32[](1);
        list[0] = reason;
    }

    // ---- C3. Early close only for markets created with allowsEarlyClose, with a reason ---------------

    function testEarlyCloseFlagIsFixedAtCreation() public {
        assertFalse(_create("plain").allowsEarlyClose());
        assertTrue(_createEarlyClose("early").allowsEarlyClose());
    }

    function testMarketCreatedWithoutTheFlagCannotCloseEarly() public {
        ProbexMarketV3 market = _create("plain");
        factory.batchCloseEarly(_one(address(market)), _reason(REASON));
        assertEq(uint256(market.marketState()), uint256(MarketState.OPEN), "still open");
        assertEq(market.closedEarlyAt(), 0);

        vm.prank(address(factory));
        vm.expectRevert(ProbexMarketV3.EarlyCloseNotAllowed.selector);
        market.closeEarly(REASON);
    }

    function testEarlyCloseRecordsTheReason() public {
        ProbexMarketV3 market = _createEarlyClose("early");
        vm.expectEmit(address(market));
        emit ProbexMarketV3.MarketClosedEarly(market.marketId(), uint64(block.timestamp), market.closeTime(), REASON);
        factory.batchCloseEarly(_one(address(market)), _reason(REASON));
        assertEq(market.closeReasonHash(), REASON);
        assertEq(uint256(market.marketState()), uint256(MarketState.CLOSED));
    }

    function testEarlyCloseNeedsAReason() public {
        ProbexMarketV3 market = _createEarlyClose("early");
        vm.prank(address(factory));
        vm.expectRevert(ProbexMarketV3.InvalidConfiguration.selector);
        market.closeEarly(bytes32(0));
    }

    function testBatchCloseEarlyNeedsOneReasonPerMarket() public {
        ProbexMarketV3 market = _createEarlyClose("early");
        vm.expectRevert(ProbexFactoryV3.InvalidBatch.selector);
        factory.batchCloseEarly(_one(address(market)), new bytes32[](0));
    }
}
