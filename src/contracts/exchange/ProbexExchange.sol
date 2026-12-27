// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ExchangeAccess} from "./ExchangeAccess.sol";
import {ExchangeSettlement} from "./ExchangeSettlement.sol";
import {Market, Order, Refusal, Status} from "./ExchangeTypes.sol";

/// @notice Probex exchange: one contract for every market. Users keep their USDC in their own wallet and sign orders. When
/// two orders match, the USDC of the bet is taken from the wallets and locked here, 1 USDC for every pair of a YES and a
/// NO token. It cannot be upgraded, and no role can move users' USDC.
contract ProbexExchange is ExchangeSettlement, EIP712 {
    using SafeERC20 for IERC20;

    /// @notice Orders come in steps of 0.01 token, so price times amount is always a whole USDC unit.
    uint128 public constant LOT = 10_000;
    uint16 public constant MAX_FEE_BPS = 200;
    uint64 public constant MIN_DISPUTE_WINDOW = 24 hours;
    uint64 public constant MAX_DISPUTE_WINDOW = 7 days;
    uint128 public constant MIN_BOND = 25e6;
    uint128 public constant MAX_BOND = 500e6;
    uint64 public constant MIN_PROPOSE_TIME = 24 hours;
    uint64 public constant MAX_DURATION = 366 days;
    uint64 public constant MAX_CANCEL_DELAY = 30 days;
    /// @notice Gas a smart wallet gets to check a signature.
    uint256 public constant SIGNATURE_GAS = 300_000;

    bytes32 public constant MARKET_TYPEHASH = keccak256(
        "Market(bytes32 termsHash,uint64 tradingEnds,uint64 closeTime,uint64 cancelTime,uint64 disputeWindow,uint128 bond,uint16 feeBps)"
    );
    bytes32 public constant ORDER_TYPEHASH = keccak256(
        "Order(address wallet,bytes32 marketId,bool buy,bool yes,uint8 priceCents,uint128 amount,uint16 maxFeeBps,uint64 expiry,uint64 epoch,uint256 salt)"
    );
    uint256 private constant CANCELLED = type(uint256).max;

    /// @notice Token units filled per order hash. The maximum value means cancelled.
    mapping(bytes32 orderHash => uint256) public filled;
    mapping(address wallet => uint64) public epochOf;

    /// @dev One match in progress, from the newer order's side.
    struct Run {
        bytes32 marketId;
        bytes32 takerHash;
        uint256 left;
        uint256 usdc; // paid (buy) or received (sell), without the fee
        uint256 fee;
        uint256 orderLimit;
        uint256 room; // how much more may be locked in this market
    }

    error Paused();
    error InvalidMarket();
    error InvalidBatch();
    error OrderRefused(Refusal reason);
    error NothingMatched();
    error NotYourOrder();
    error InvalidAmount();

    event MarketRecorded(bytes32 indexed marketId, bytes32 indexed termsHash, Market terms);
    event Matched(
        bytes32 indexed marketId,
        address indexed maker,
        address indexed taker,
        bytes32 makerHash,
        bytes32 takerHash,
        bool makerBuys,
        bool makerYes,
        bool takerBuys,
        bool takerYes,
        uint8 priceCents, // of the waiting order
        uint256 amount,
        uint256 takerFee
    );
    event OrderSkipped(bytes32 indexed orderHash, Refusal reason);
    event OrderCancelled(bytes32 indexed orderHash, address indexed wallet);
    event AllOrdersCancelled(address indexed wallet, uint64 epoch);
    event Merged(bytes32 indexed marketId, address indexed wallet, uint256 amount);

    constructor(Setup memory s) ExchangeAccess(s) EIP712("Probex Exchange", "1") {}

    // ---------------------------------------------------------------- matching

    /// @notice Fills a newer order against waiting ones, in the given order, each at the waiting order's price. A waiting
    /// order that cannot be filled is skipped. Reverts when the newer order cannot be filled or paid, or nothing matched.
    function matchOrders(
        Market calldata terms,
        Order calldata taker,
        bytes calldata takerSignature,
        Order[] calldata makers,
        bytes[] calldata makerSignatures
    ) external onlyRole(OPERATOR_ROLE) nonReentrant {
        if (makers.length == 0 || makers.length != makerSignatures.length) revert InvalidBatch();
        Run memory run;
        run.marketId = _openMarket(terms);
        run.orderLimit = limits.order;
        run.room = _room(run.marketId);
        run.takerHash = hashOrder(taker);
        Refusal reason;
        (reason, run.left) = _check(run, taker, run.takerHash);
        if (reason == Refusal.NONE && taker.maxFeeBps < terms.feeBps) reason = Refusal.FEE_TOO_HIGH;
        if (reason == Refusal.NONE && !_signedBy(taker.wallet, run.takerHash, takerSignature)) reason = Refusal.BAD_SIGNATURE;
        if (reason != Refusal.NONE) revert OrderRefused(reason);

        uint256 wanted = run.left;
        uint256[] memory due = new uint256[](makers.length);
        for (uint256 i; i < makers.length && run.left != 0; ++i) {
            due[i] = _fill(run, terms.feeBps, taker, makers[i], makerSignatures[i]);
        }
        uint256 amount = wanted - run.left;
        if (amount == 0) revert NothingMatched();
        filled[run.takerHash] += amount;
        feesOwed += run.fee;

        // First everything the newer order brings, then every payment.
        if (taker.buy) {
            _addTokens(run.marketId, taker, amount);
            usdc.safeTransferFrom(taker.wallet, address(this), run.usdc + run.fee);
        } else {
            if (!_takeTokens(run.marketId, taker, amount)) revert OrderRefused(Refusal.NO_TOKENS);
        }
        for (uint256 i; i < makers.length; ++i) {
            if (due[i] != 0) _pay(makers[i].wallet, due[i]);
        }
        if (!taker.buy) _pay(taker.wallet, run.usdc - run.fee);
    }

    /// @dev Fills one waiting order as far as both allow. Returns the USDC to pay to its wallet.
    function _fill(Run memory run, uint256 feeBps, Order calldata taker, Order calldata maker, bytes calldata signature)
        private
        returns (uint256 due)
    {
        bytes32 makerHash = hashOrder(maker);
        (Refusal reason, uint256 amount) = _check(run, maker, makerHash);
        if (reason == Refusal.NONE) {
            if (amount > run.left) amount = run.left;
            reason = _crosses(taker, maker);
        }
        bool pair = taker.yes != maker.yes;
        if (reason == Refusal.NONE && pair && taker.buy && amount > run.room) {
            // A new pair fills up to the limits, in whole steps.
            amount = run.room - run.room % LOT;
            if (amount == 0) reason = Refusal.LIMIT;
        }
        if (reason == Refusal.NONE && !_signedBy(maker.wallet, makerHash, signature)) reason = Refusal.BAD_SIGNATURE;
        uint256 makerUsdc = amount * maker.priceCents / 100;
        if (reason == Refusal.NONE) {
            if (maker.buy) {
                if (_pull(maker.wallet, makerUsdc)) _addTokens(run.marketId, maker, amount);
                else reason = Refusal.NO_USDC;
            } else {
                if (_takeTokens(run.marketId, maker, amount)) due = makerUsdc;
                else reason = Refusal.NO_TOKENS;
            }
        }
        if (reason != Refusal.NONE) {
            emit OrderSkipped(makerHash, reason);
            return 0;
        }

        filled[makerHash] += amount;
        if (pair) _changeLocked(run, taker.buy, amount);
        uint256 takerUsdc = pair ? amount - makerUsdc : makerUsdc;
        uint256 fee = (takerUsdc * feeBps + 9_999) / 10_000;
        run.left -= amount;
        run.usdc += takerUsdc;
        run.fee += fee;
        _emitMatched(run, taker, maker, makerHash, amount, fee);
    }

    /// @dev The terms of this order alone. Returns what is left of it.
    function _check(Run memory run, Order calldata o, bytes32 orderHash) private view returns (Refusal, uint256 left) {
        if (o.marketId != run.marketId) return (Refusal.WRONG_MARKET, 0);
        if (o.priceCents == 0 || o.priceCents > 99) return (Refusal.BAD_PRICE, 0);
        if (o.amount == 0 || o.amount % LOT != 0) return (Refusal.BAD_AMOUNT, 0);
        if (o.buy && uint256(o.amount) * o.priceCents / 100 > run.orderLimit) return (Refusal.TOO_LARGE, 0);
        if (block.timestamp >= o.expiry) return (Refusal.EXPIRED, 0);
        uint256 done = filled[orderHash];
        if (done == CANCELLED || o.epoch != epochOf[o.wallet]) return (Refusal.CANCELLED, 0);
        if (done >= o.amount) return (Refusal.FILLED, 0);
        return (Refusal.NONE, o.amount - done);
    }

    /// @dev Two buys of different sides make a pair, two sales of different sides end one, and a buy and a sale of the same
    /// side move tokens. In each case the two prices must meet.
    function _crosses(Order calldata taker, Order calldata maker) private pure returns (Refusal) {
        if (taker.wallet == maker.wallet) return Refusal.SAME_WALLET;
        bool meets;
        if (taker.yes == maker.yes) {
            if (taker.buy != maker.buy) {
                meets = taker.buy ? taker.priceCents >= maker.priceCents : taker.priceCents <= maker.priceCents;
            }
        } else if (taker.buy == maker.buy) {
            uint256 sum = uint256(taker.priceCents) + maker.priceCents;
            meets = taker.buy ? sum >= 100 : sum <= 100;
        }
        return meets ? Refusal.NONE : Refusal.NO_CROSS;
    }

    // ---------------------------------------------------------------- what a user can do without Probex

    /// @notice Cancels one of your orders, also one that was partly filled.
    function cancelOrder(Order calldata order) external nonReentrant {
        if (order.wallet != msg.sender) revert NotYourOrder();
        bytes32 orderHash = hashOrder(order);
        filled[orderHash] = CANCELLED;
        emit OrderCancelled(orderHash, msg.sender);
    }

    /// @notice Cancels every order you signed until now.
    function cancelAllOrders() external nonReentrant {
        uint64 epoch = ++epochOf[msg.sender];
        emit AllOrdersCancelled(msg.sender, epoch);
    }

    /// @notice Turns your own YES and NO, the same number of each, back into USDC. Possible until the result is final.
    function merge(bytes32 marketId, uint128 amount) external nonReentrant {
        if (amount == 0 || amount % LOT != 0) revert InvalidAmount();
        MarketState storage m = _markets[marketId];
        if (m.status == Status.NONE || m.status == Status.FINAL) revert WrongStatus();
        Position storage p = positions[marketId][msg.sender];
        if (p.yes < amount || p.no < amount) revert InvalidAmount();
        p.yes -= amount;
        p.no -= amount;
        m.locked -= amount;
        totalLocked -= amount;
        usdc.safeTransfer(msg.sender, amount);
        emit Merged(marketId, msg.sender, amount);
    }

    // ---------------------------------------------------------------- views

    function marketIdOf(Market calldata t) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                MARKET_TYPEHASH, t.termsHash, t.tradingEnds, t.closeTime, t.cancelTime, t.disputeWindow, t.bond, t.feeBps
            )
        );
    }

    function hashOrder(Order calldata o) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                ORDER_TYPEHASH, o.wallet, o.marketId, o.buy, o.yes, o.priceCents, o.amount, o.maxFeeBps, o.expiry, o.epoch, o.salt
            )
        );
    }

    /// @notice The hash a wallet signs for an order.
    function digestOf(Order calldata o) external view returns (bytes32) {
        return _hashTypedDataV4(hashOrder(o));
    }

    // ---------------------------------------------------------------- internal

    /// @dev Records the market at its first match. Both traders signed its id, so these are the terms they agreed to.
    function _openMarket(Market calldata t) private returns (bytes32 marketId) {
        marketId = marketIdOf(t);
        if (paused || marketPaused[marketId]) revert Paused();
        if (block.timestamp >= t.tradingEnds) revert TooLate();
        MarketState storage m = _markets[marketId];
        if (m.status == Status.OPEN) return marketId;
        if (m.status != Status.NONE) revert WrongStatus();
        if (
            t.termsHash == bytes32(0) || t.tradingEnds > t.closeTime || t.closeTime > block.timestamp + MAX_DURATION
                || t.disputeWindow < MIN_DISPUTE_WINDOW || t.disputeWindow > MAX_DISPUTE_WINDOW || t.bond < MIN_BOND
                || t.bond > MAX_BOND || t.feeBps > MAX_FEE_BPS || t.cancelTime > uint256(t.closeTime) + MAX_CANCEL_DELAY
                || t.cancelTime < uint256(t.closeTime) + MIN_PROPOSE_TIME + t.disputeWindow + ARBITRATION_WINDOW
        ) revert InvalidMarket();
        m.closeTime = uint40(t.closeTime);
        m.cancelTime = uint40(t.cancelTime);
        m.disputeWindow = uint32(t.disputeWindow);
        m.status = Status.OPEN;
        m.bond = t.bond;
        emit MarketRecorded(marketId, t.termsHash, t);
    }

    function _room(bytes32 marketId) private view returns (uint256) {
        uint256 inMarket = _markets[marketId].locked;
        uint256 marketRoom = limits.market > inMarket ? limits.market - inMarket : 0;
        uint256 totalRoom = limits.total > totalLocked ? limits.total - totalLocked : 0;
        return marketRoom < totalRoom ? marketRoom : totalRoom;
    }

    function _changeLocked(Run memory run, bool more, uint256 amount) private {
        MarketState storage m = _markets[run.marketId];
        if (more) {
            m.locked += uint128(amount);
            totalLocked += amount;
            run.room -= amount;
        } else {
            m.locked -= uint128(amount);
            totalLocked -= amount;
        }
    }

    function _addTokens(bytes32 marketId, Order calldata o, uint256 amount) private {
        Position storage p = positions[marketId][o.wallet];
        if (o.yes) p.yes += uint128(amount);
        else p.no += uint128(amount);
    }

    function _takeTokens(bytes32 marketId, Order calldata o, uint256 amount) private returns (bool) {
        Position storage p = positions[marketId][o.wallet];
        if ((o.yes ? p.yes : p.no) < amount) return false;
        if (o.yes) p.yes -= uint128(amount);
        else p.no -= uint128(amount);
        return true;
    }

    /// @dev Takes USDC from a waiting order's wallet; false when USDC refuses. Running out of gas is not a refusal.
    function _pull(address wallet, uint256 amount) private returns (bool ok) {
        uint256 gasBefore = gasleft();
        ok = usdc.trySafeTransferFrom(wallet, address(this), amount);
        if (!ok && gasleft() < gasBefore / 8) revert OutOfGas();
    }

    /// @dev A normal wallet's signature, or a smart wallet's own answer (ERC-1271). The smart wallet gets a fixed amount of
    /// gas and only 32 bytes of its answer are read, so it cannot use up the gas of the other orders.
    function _signedBy(address wallet, bytes32 orderHash, bytes calldata signature) private view returns (bool) {
        bytes32 digest = _hashTypedDataV4(orderHash);
        (address signer, ECDSA.RecoverError problem,) = ECDSA.tryRecoverCalldata(digest, signature);
        if (problem == ECDSA.RecoverError.NoError && signer == wallet) return true;
        if (wallet.code.length == 0) return false;
        bytes memory question = abi.encodeCall(IERC1271.isValidSignature, (digest, signature));
        if (gasleft() < SIGNATURE_GAS + SIGNATURE_GAS / 32 + 10_000) revert OutOfGas();
        uint256 gasLimit = SIGNATURE_GAS;
        bool ok;
        uint256 answer;
        assembly ("memory-safe") {
            mstore(0, 0)
            ok := staticcall(gasLimit, wallet, add(question, 32), mload(question), 0, 32)
            ok := and(ok, gt(returndatasize(), 31))
            answer := mload(0)
        }
        return ok && answer == uint256(bytes32(IERC1271.isValidSignature.selector));
    }

    function _emitMatched(Run memory run, Order calldata taker, Order calldata maker, bytes32 makerHash, uint256 amount, uint256 fee)
        private
    {
        emit Matched(
            run.marketId, maker.wallet, taker.wallet, makerHash, run.takerHash, maker.buy, maker.yes, taker.buy, taker.yes,
            maker.priceCents, amount, fee
        );
    }
}
