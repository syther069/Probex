// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ExchangeAccess} from "./ExchangeAccess.sol";
import {Outcome, Status} from "./ExchangeTypes.sol";

/// @notice Results and payouts, with the rules of ProbexSettlementOracleV3: propose, a dispute window, a ruling, final,
/// and a cancel at 0.50 when nobody settles. USDC leaves only to the wallet it belongs to, or to the treasury for fees.
abstract contract ExchangeSettlement is ExchangeAccess, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Time the arbiter has after the dispute window, before the market can be cancelled.
    uint64 public constant ARBITRATION_WINDOW = 48 hours;
    /// @notice A bond of a dispute nobody decided goes back to the disputer after this, unless the arbiter decided about it.
    uint64 public constant HELD_BOND_TIMEOUT = 30 days;

    struct MarketState {
        uint40 closeTime;
        uint40 cancelTime;
        uint32 disputeWindow;
        uint40 proposedAt;
        /// When the bond of an undecided dispute was held at a cancel; 0 when none is.
        uint40 bondHeldAt;
        Status status;
        /// The proposed outcome until the status is FINAL, then the result.
        Outcome outcome;
        /// USDC locked: 1 per pair, less what was paid out.
        uint128 locked;
        uint128 bond;
        address disputer;
    }

    /// @dev Token units (6 decimals) per wallet and market.
    struct Position {
        uint128 yes;
        uint128 no;
    }

    mapping(bytes32 marketId => MarketState) internal _markets;
    mapping(bytes32 marketId => mapping(address wallet => Position)) public positions;
    /// @notice USDC a wallet is owed because USDC refused a payment to it. Anyone can send it with sendUnpaid().
    mapping(address wallet => uint256) public unpaid;

    /// @notice The four parts of the USDC this contract must hold.
    uint256 public totalLocked;
    uint256 public totalBonds;
    uint256 public totalUnpaid;
    uint256 public feesOwed;

    error WrongStatus();
    error InvalidOutcome();
    error TooEarly();
    error TooLate();
    error NothingToDo();
    error OutOfGas();

    event OutcomeProposed(bytes32 indexed marketId, Outcome outcome, uint64 disputeUntil, address indexed proposer);
    event OutcomeDisputed(bytes32 indexed marketId, address indexed disputer, uint128 bond);
    event OutcomeFinal(bytes32 indexed marketId, Outcome outcome);
    event BondReturned(bytes32 indexed marketId, address indexed disputer, uint128 bond);
    event BondLost(bytes32 indexed marketId, address indexed disputer, uint128 bond);
    event BondHeld(bytes32 indexed marketId, address indexed disputer, uint128 bond);
    event PaidOut(bytes32 indexed marketId, address indexed wallet, uint256 yes, uint256 no, uint256 usdc);
    event PaymentHeld(address indexed wallet, uint256 usdc);
    event UnpaidSent(address indexed wallet, uint256 usdc);
    event FeesSent(address indexed treasury, uint256 usdc);

    // ---------------------------------------------------------------- results

    function propose(bytes32 marketId, Outcome outcome) external onlyRole(PROPOSER_ROLE) {
        if (outcome == Outcome.NONE) revert InvalidOutcome();
        MarketState storage m = _markets[marketId];
        if (m.status != Status.OPEN) revert WrongStatus();
        if (block.timestamp < m.closeTime) revert TooEarly();
        // The whole dispute window and the arbiter's time must fit before the cancel time.
        if (block.timestamp + m.disputeWindow + ARBITRATION_WINDOW > m.cancelTime) revert TooLate();
        m.status = Status.PROPOSED;
        m.outcome = outcome;
        m.proposedAt = uint40(block.timestamp);
        emit OutcomeProposed(marketId, outcome, uint64(block.timestamp) + m.disputeWindow, msg.sender);
    }

    /// @notice Anyone can dispute a proposed result by posting the market's bond.
    function dispute(bytes32 marketId) external nonReentrant {
        MarketState storage m = _markets[marketId];
        if (m.status != Status.PROPOSED) revert WrongStatus();
        if (block.timestamp >= uint256(m.proposedAt) + m.disputeWindow) revert TooLate();
        m.status = Status.DISPUTED;
        m.disputer = msg.sender;
        totalBonds += m.bond;
        usdc.safeTransferFrom(msg.sender, address(this), m.bond);
        emit OutcomeDisputed(marketId, msg.sender, m.bond);
    }

    /// @notice The arbiter's ruling is final. The bond comes back when it differs from the proposal, else it joins the fees.
    /// Only after the dispute window, so that a stolen arbiter key can be stopped, and only by an arbiter whose wait is over.
    function rule(bytes32 marketId, Outcome outcome) external onlyRole(ARBITER_ROLE) nonReentrant {
        if (outcome == Outcome.NONE) revert InvalidOutcome();
        MarketState storage m = _markets[marketId];
        if (m.status != Status.DISPUTED) revert WrongStatus();
        if (block.timestamp < uint256(m.proposedAt) + m.disputeWindow || block.timestamp < arbiterFrom[msg.sender]) revert TooEarly();
        bool disputerWon = outcome != m.outcome;
        _finalize(marketId, m, outcome);
        _settleBond(marketId, m, disputerWon);
    }

    /// @notice Makes an undisputed result final. Anyone can.
    function finalize(bytes32 marketId) external {
        MarketState storage m = _markets[marketId];
        if (m.status != Status.PROPOSED) revert WrongStatus();
        if (block.timestamp < uint256(m.proposedAt) + m.disputeWindow) revert TooEarly();
        _finalize(marketId, m, m.outcome);
    }

    /// @notice Cancels a market nobody settled in time, or whose dispute nobody decided. Anyone can. A proposed result
    /// that nobody disputed can only be finalized, so the losing side can never cancel it away.
    function cancelExpired(bytes32 marketId) external {
        MarketState storage m = _markets[marketId];
        if (m.status != Status.OPEN && m.status != Status.DISPUTED) revert WrongStatus();
        if (block.timestamp < m.cancelTime) revert TooEarly();
        if (m.status == Status.DISPUTED) {
            m.bondHeldAt = uint40(block.timestamp);
            emit BondHeld(marketId, m.disputer, m.bond);
        }
        _finalize(marketId, m, Outcome.CANCELLED);
    }

    /// @notice Where the bond of a dispute goes that ended in a cancel. The arbiter decides; after 30 days without a
    /// decision anyone can send it back to the disputer.
    function releaseHeldBond(bytes32 marketId, bool toDisputer) external nonReentrant {
        MarketState storage m = _markets[marketId];
        if (m.bondHeldAt == 0) revert NothingToDo();
        if (!hasRole(ARBITER_ROLE, msg.sender)) {
            if (!toDisputer || block.timestamp < uint256(m.bondHeldAt) + HELD_BOND_TIMEOUT) revert TooEarly();
        }
        m.bondHeldAt = 0;
        _settleBond(marketId, m, toDisputer);
    }

    // ---------------------------------------------------------------- payouts

    /// @notice Pays these wallets what a final market owes them. Anyone can call it. A wallet with nothing left is passed
    /// over, and a payment USDC refuses is kept for that wallet, so one wallet never stops the others.
    function payOut(bytes32 marketId, address[] calldata wallets) external nonReentrant {
        MarketState storage m = _markets[marketId];
        if (m.status != Status.FINAL) revert WrongStatus();
        Outcome outcome = m.outcome;
        uint256 sum;
        for (uint256 i; i < wallets.length; ++i) {
            address wallet = wallets[i];
            Position memory p = positions[marketId][wallet];
            if (p.yes == 0 && p.no == 0) continue;
            delete positions[marketId][wallet];
            // Amounts are in steps of 10,000 units, so half of them is exact.
            uint256 due = outcome == Outcome.YES ? p.yes : outcome == Outcome.NO ? p.no : (uint256(p.yes) + p.no) / 2;
            sum += due;
            if (due != 0) _pay(wallet, due);
            emit PaidOut(marketId, wallet, p.yes, p.no, due);
        }
        m.locked -= uint128(sum);
        totalLocked -= sum;
    }

    /// @notice Tries again to send a wallet the USDC that was refused before. Anyone can; it only goes to that wallet.
    function sendUnpaid(address wallet) external nonReentrant {
        uint256 amount = unpaid[wallet];
        if (amount == 0) revert NothingToDo();
        unpaid[wallet] = 0;
        totalUnpaid -= amount;
        usdc.safeTransfer(wallet, amount);
        emit UnpaidSent(wallet, amount);
    }

    /// @notice Sends all fees and lost bonds to the treasury. Anyone can.
    function sendFees() external nonReentrant {
        uint256 amount = feesOwed;
        if (amount == 0) revert NothingToDo();
        feesOwed = 0;
        usdc.safeTransfer(treasury, amount);
        emit FeesSent(treasury, amount);
    }

    // ---------------------------------------------------------------- views

    function market(bytes32 marketId) external view returns (MarketState memory) {
        return _markets[marketId];
    }

    /// @notice What this contract owes to everybody. Its USDC balance is never below this.
    function owed() external view returns (uint256) {
        return totalLocked + totalBonds + totalUnpaid + feesOwed;
    }

    // ---------------------------------------------------------------- internal

    function _finalize(bytes32 marketId, MarketState storage m, Outcome outcome) private {
        m.status = Status.FINAL;
        m.outcome = outcome;
        emit OutcomeFinal(marketId, outcome);
    }

    function _settleBond(bytes32 marketId, MarketState storage m, bool toDisputer) private {
        uint128 bond = m.bond;
        totalBonds -= bond;
        if (toDisputer) {
            _pay(m.disputer, bond);
            emit BondReturned(marketId, m.disputer, bond);
        } else {
            feesOwed += bond;
            emit BondLost(marketId, m.disputer, bond);
        }
    }

    /// @dev Sends USDC, or writes it down for the wallet when USDC refuses (a blocked address). A call that failed after
    /// using most of the gas ran out of it: then everything reverts, so a payment is never held back for lack of gas.
    function _pay(address wallet, uint256 amount) internal {
        uint256 gasBefore = gasleft();
        if (usdc.trySafeTransfer(wallet, amount)) return;
        if (gasleft() < gasBefore / 8) revert OutOfGas();
        unpaid[wallet] += amount;
        totalUnpaid += amount;
        emit PaymentHeld(wallet, amount);
    }
}
