// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {AccessControlDefaultAdminRules} from
    "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";

/// @notice Who may do what, the limits, the pause and the treasury. No function here moves USDC, and none can change a
/// market, an order, a position or a result.
abstract contract ExchangeAccess is AccessControlDefaultAdminRules {
    /// Submits matches. Cannot go beyond what the two wallets signed.
    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");
    /// Proposes results.
    bytes32 public constant PROPOSER_ROLE = keccak256("PROPOSER_ROLE");
    /// Decides disputed results.
    bytes32 public constant ARBITER_ROLE = keccak256("ARBITER_ROLE");
    /// Pauses matches and lowers limits.
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    uint48 public constant ADMIN_DELAY = 2 days;

    struct Limits {
        uint128 order; // USDC one buy order may cost at its price
        uint128 market; // USDC locked in one market
        uint128 total; // USDC locked in all markets
    }

    struct Setup {
        address usdc;
        address admin;
        address operator;
        address proposer;
        address arbiter;
        address pauser;
        address treasury;
        Limits limits;
        Limits hardLimits;
    }

    IERC20 public immutable usdc;
    uint128 public immutable hardOrderLimit;
    uint128 public immutable hardMarketLimit;
    uint128 public immutable hardTotalLimit;

    Limits public limits;
    Limits public pendingLimits;
    /// @notice When the scheduled raise can be applied; 0 when there is none.
    uint64 public pendingLimitsAt;

    bool public paused;
    mapping(bytes32 marketId => bool) public marketPaused;

    address public treasury;
    address public pendingTreasury;
    uint64 public pendingTreasuryAt;

    /// @notice When an arbiter that was named after the deployment may decide. 0 for the first one.
    mapping(address arbiter => uint256) public arbiterFrom;

    error InvalidSetup();
    error RolesConflict();
    error NotReady();
    error NotPendingTreasury();

    event LimitsChanged(uint128 order, uint128 market, uint128 total);
    event LimitRaiseScheduled(uint128 order, uint128 market, uint128 total, uint64 readyAt);
    event LimitRaiseCancelled();
    event PauseChanged(bool paused, address indexed by);
    event MarketPauseChanged(bytes32 indexed marketId, bool paused, address indexed by);
    event TreasuryChangeScheduled(address indexed treasury, uint64 readyAt);
    event TreasuryChanged(address indexed previous, address indexed current);

    /// @dev Every role goes to its final wallet here, so the deploying wallet never has any power.
    constructor(Setup memory s) AccessControlDefaultAdminRules(ADMIN_DELAY, s.admin) {
        if (
            s.operator == address(0) || s.proposer == address(0) || s.arbiter == address(0) || s.pauser == address(0)
                || s.treasury == address(0) || s.treasury == address(this) || s.usdc.code.length == 0
                || s.admin == s.operator || s.admin == s.proposer || s.admin == s.arbiter || s.admin == s.pauser
        ) revert InvalidSetup();
        if (IERC20Metadata(s.usdc).decimals() != 6) revert InvalidSetup();
        if (!_ordered(s.limits) || !_ordered(s.hardLimits) || !_within(s.limits, s.hardLimits)) revert InvalidSetup();
        usdc = IERC20(s.usdc);
        hardOrderLimit = s.hardLimits.order;
        hardMarketLimit = s.hardLimits.market;
        hardTotalLimit = s.hardLimits.total;
        _grantRole(OPERATOR_ROLE, s.operator);
        _grantRole(PROPOSER_ROLE, s.proposer);
        _grantRole(ARBITER_ROLE, s.arbiter);
        arbiterFrom[s.arbiter] = 0; // the first one does not wait
        _grantRole(PAUSER_ROLE, s.pauser);
        treasury = s.treasury;
        emit TreasuryChanged(address(0), s.treasury);
        _setLimits(s.limits);
    }

    /// @notice Stops or allows new matches, everywhere. Results, payouts, cancelling orders and merging go on.
    function setPaused(bool paused_) external onlyRole(PAUSER_ROLE) {
        paused = paused_;
        emit PauseChanged(paused_, msg.sender);
    }

    /// @notice The same for one market. It works before the market's first match too.
    function setMarketPaused(bytes32 marketId, bool paused_) external onlyRole(PAUSER_ROLE) {
        marketPaused[marketId] = paused_;
        emit MarketPauseChanged(marketId, paused_, msg.sender);
    }

    /// @notice Lowers limits at once and drops any scheduled raise. Bets that exist are untouched.
    function lowerLimits(Limits calldata next) external onlyRole(PAUSER_ROLE) {
        if (!_ordered(next) || !_within(next, limits)) revert InvalidSetup();
        if (pendingLimitsAt != 0) _dropRaise();
        _setLimits(next);
    }

    /// @notice Raises limits after 2 days, never above the hard limits. Replaces an earlier schedule.
    function scheduleLimitRaise(Limits calldata next) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (!_ordered(next) || !_within(next, Limits(hardOrderLimit, hardMarketLimit, hardTotalLimit))) revert InvalidSetup();
        pendingLimits = next;
        pendingLimitsAt = uint64(block.timestamp) + ADMIN_DELAY;
        emit LimitRaiseScheduled(next.order, next.market, next.total, pendingLimitsAt);
    }

    function applyLimitRaise() external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (pendingLimitsAt == 0 || block.timestamp < pendingLimitsAt) revert NotReady();
        Limits memory next = pendingLimits;
        delete pendingLimits;
        pendingLimitsAt = 0;
        _setLimits(next);
    }

    function cancelLimitRaise() external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (pendingLimitsAt == 0) revert NotReady();
        _dropRaise();
    }

    /// @notice The new treasury has to accept after 2 days, so a typo cannot lose the fees. address(0) drops the change.
    function scheduleTreasury(address next) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (next == address(this)) revert InvalidSetup();
        pendingTreasury = next;
        pendingTreasuryAt = uint64(block.timestamp) + ADMIN_DELAY;
        emit TreasuryChangeScheduled(next, pendingTreasuryAt);
    }

    function acceptTreasury() external {
        if (msg.sender != pendingTreasury) revert NotPendingTreasury();
        if (block.timestamp < pendingTreasuryAt) revert NotReady();
        emit TreasuryChanged(treasury, msg.sender);
        treasury = msg.sender;
        pendingTreasury = address(0);
        pendingTreasuryAt = 0;
    }

    /// @dev Matching, proposing, ruling and pausing are four wallets: one that has any of these roles gets no second one.
    /// A new arbiter waits 2 days, so a stolen admin key cannot name one and decide at once.
    function _grantRole(bytes32 role, address account) internal override returns (bool) {
        if (role != DEFAULT_ADMIN_ROLE && !hasRole(role, account)) {
            if (
                hasRole(OPERATOR_ROLE, account) || hasRole(PROPOSER_ROLE, account) || hasRole(ARBITER_ROLE, account)
                    || hasRole(PAUSER_ROLE, account)
            ) revert RolesConflict();
            if (role == ARBITER_ROLE) arbiterFrom[account] = block.timestamp + ADMIN_DELAY;
        }
        return super._grantRole(role, account);
    }

    function _dropRaise() private {
        delete pendingLimits;
        pendingLimitsAt = 0;
        emit LimitRaiseCancelled();
    }

    function _setLimits(Limits memory next) private {
        limits = next;
        emit LimitsChanged(next.order, next.market, next.total);
    }

    function _ordered(Limits memory l) private pure returns (bool) {
        return l.order != 0 && l.order <= l.market && l.market <= l.total;
    }

    function _within(Limits memory l, Limits memory most) private pure returns (bool) {
        return l.order <= most.order && l.market <= most.market && l.total <= most.total;
    }
}
