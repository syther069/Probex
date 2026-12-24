// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IProbexOracleAdapterV3} from "./interfaces/IProbexOracleAdapterV3.sol";
import {IProbexOracleConsumerV3} from "./interfaces/IProbexOracleConsumerV3.sol";

interface IProbexMarketStateViewV3 {
    function marketState() external view returns (uint8);
    function voidAfter() external view returns (uint64);
}

interface IProbexMarketRegistryV3 {
    function isRegisteredMarket(address market) external view returns (bool);
}

/// @notice Probex V3 settlement oracle. Acts as its own adapter (oracle() == address(this)).
/// Flow: market requests -> trusted proposer proposes -> anyone may dispute within liveness by
/// posting `bond` -> arbiter multisig arbitrates; or anyone settles after an undisputed liveness.
contract ProbexSettlementOracleV3 is IProbexOracleAdapterV3, ReentrancyGuard {
    using SafeERC20 for IERC20;

    int256 public constant YES_PRICE = 1e18;
    int256 public constant NO_PRICE = 0;
    int256 public constant UNDETERMINED_PRICE = 5e17;

    enum RequestState {
        NONE,
        REQUESTED,
        PROPOSED,
        DISPUTED,
        SETTLED
    }

    struct Request {
        address market;
        bytes32 marketId;
        bytes32 identifier;
        address rewardCurrency;
        uint256 reward;
        uint128 bond;
        uint64 liveness;
        uint64 requestedAt;
        uint64 proposedAt;
        RequestState state;
        int256 proposedPrice;
        int256 settledPrice;
        address disputer;
    }

    IERC20 public immutable bondToken;

    address public owner;
    address public proposer;
    address public arbiter;
    address public treasury;
    /// @dev V2.1: ownership moves in two steps (transferOwnership, then acceptOwnership by the new owner).
    address public pendingOwner;
    /// @dev V2.1: only markets this factory registered can request resolution. Set once by the owner.
    address public factory;
    /// @dev V2.1: a treasury change waits TREASURY_CHANGE_DELAY and is accepted by the new treasury.
    address public pendingTreasury;
    uint64 public pendingTreasuryExecutableAt;
    uint64 public constant TREASURY_CHANGE_DELAY = 2 days;
    /// @dev V2.1: on a void, an unarbitrated dispute bond is held for the arbiter instead of refunded.
    mapping(bytes32 requestKey => uint256 amount) public heldBond;
    /// @dev V3 (C5): when the bond was held. After HELD_BOND_TIMEOUT without a ruling, it goes back to the disputer.
    /// The maximum value means the disputer lost, so only the arbiter can release it.
    mapping(bytes32 requestKey => uint64 heldAt) public heldBondSince;
    uint64 public constant HELD_BOND_TIMEOUT = 30 days;

    uint256 public requestNonce;
    mapping(bytes32 requestKey => Request) private _requests;
    mapping(address market => bytes32 requestKey) public marketRequest;

    /// @notice Time the arbiter has to rule on a dispute before the market can be voided (matches the market's).
    uint64 public constant ARBITRATION_WINDOW = 48 hours;

    error Unauthorized();
    error ZeroAddress();
    error InvalidPrice();
    error InvalidRequest();
    error InvalidState();
    error AlreadyRequested();
    error LivenessNotExpired();
    error LivenessExpired();
    error InvalidLiveness();
    error TooLateToPropose();
    error UnregisteredMarket();
    error HeldBondNotExpired();

    event OwnerUpdated(address indexed previousOwner, address indexed newOwner);
    event ProposerUpdated(address indexed previousProposer, address indexed newProposer);
    event ArbiterUpdated(address indexed previousArbiter, address indexed newArbiter);
    event TreasuryUpdated(address indexed previousTreasury, address indexed newTreasury);
    event ResolutionRequested(
        bytes32 indexed requestKey, address indexed market, bytes32 indexed marketId, uint256 reward, uint128 bond, uint64 liveness
    );
    event OutcomeProposed(bytes32 indexed requestKey, address indexed proposer, int256 price, uint64 expiresAt);
    event OutcomeDisputed(bytes32 indexed requestKey, address indexed disputer, uint128 bond);
    event OutcomeArbitrated(bytes32 indexed requestKey, int256 proposedPrice, int256 finalPrice, bool disputerWon);
    event DisputeBondRefunded(bytes32 indexed requestKey, address indexed disputer, uint128 amount);
    event DisputeBondForfeited(bytes32 indexed requestKey, address indexed treasury, uint128 amount);
    event RequestSettled(bytes32 indexed requestKey, address indexed market, int256 price);
    event VoidedRequestClosed(bytes32 indexed requestKey, address indexed market);
    event OwnershipTransferStarted(address indexed owner, address indexed pendingOwner);
    event FactorySet(address indexed factory);
    event TreasuryChangeProposed(address indexed pendingTreasury, uint64 executableAt);
    event DisputeBondHeld(bytes32 indexed requestKey, address indexed disputer, uint128 amount);
    event HeldBondReleased(bytes32 indexed requestKey, address indexed to, uint256 amount, bool toDisputer);

    /// @dev MarketState.VOIDED in ProbexTypesV3 (OPEN, CLOSED, RESOLVED, VOIDED).
    uint8 private constant MARKET_STATE_VOIDED = 3;

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    constructor(address owner_, address proposer_, address arbiter_, address bondToken_, address treasury_) {
        if (
            owner_ == address(0) || proposer_ == address(0) || arbiter_ == address(0) || bondToken_ == address(0)
                || treasury_ == address(0)
        ) revert ZeroAddress();
        owner = owner_;
        proposer = proposer_;
        arbiter = arbiter_;
        bondToken = IERC20(bondToken_);
        treasury = treasury_;
        emit OwnerUpdated(address(0), owner_);
        emit ProposerUpdated(address(0), proposer_);
        emit ArbiterUpdated(address(0), arbiter_);
        emit TreasuryUpdated(address(0), treasury_);
    }

    /// @notice Factory policy check: IProbexOracleAdapterIdentityV3(adapter).oracle() == policy.oracle.
    function oracle() external view returns (address) {
        return address(this);
    }

    // ---------------------------------------------------------------- admin

    /// @notice Step 1 of an ownership change. address(0) cancels a pending transfer.
    function transferOwnership(address newOwner) external onlyOwner {
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    /// @notice Step 2: only the pending owner can accept, so a typo cannot lose the contract.
    function acceptOwnership() external {
        if (msg.sender != pendingOwner || msg.sender == address(0)) revert Unauthorized();
        emit OwnerUpdated(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    /// @notice Binds the factory whose registered markets may request resolution. Once only.
    function setFactory(address factory_) external onlyOwner {
        if (factory != address(0)) revert InvalidState();
        if (factory_ == address(0)) revert ZeroAddress();
        factory = factory_;
        emit FactorySet(factory_);
    }

    function setProposer(address newProposer) external onlyOwner {
        if (newProposer == address(0)) revert ZeroAddress();
        emit ProposerUpdated(proposer, newProposer);
        proposer = newProposer;
    }

    function setArbiter(address newArbiter) external onlyOwner {
        if (newArbiter == address(0)) revert ZeroAddress();
        emit ArbiterUpdated(arbiter, newArbiter);
        arbiter = newArbiter;
    }

    /// @notice Treasury change, step 1 (owner). The new treasury accepts after TREASURY_CHANGE_DELAY.
    function proposeTreasury(address newTreasury) external onlyOwner {
        if (newTreasury == address(0)) revert ZeroAddress();
        pendingTreasury = newTreasury;
        pendingTreasuryExecutableAt = uint64(block.timestamp) + TREASURY_CHANGE_DELAY;
        emit TreasuryChangeProposed(newTreasury, pendingTreasuryExecutableAt);
    }

    function cancelTreasuryChange() external onlyOwner {
        pendingTreasury = address(0);
        pendingTreasuryExecutableAt = 0;
        emit TreasuryChangeProposed(address(0), 0);
    }

    function acceptTreasury() external {
        if (msg.sender != pendingTreasury || msg.sender == address(0)) revert Unauthorized();
        if (block.timestamp < pendingTreasuryExecutableAt) revert InvalidState();
        emit TreasuryUpdated(treasury, msg.sender);
        treasury = msg.sender;
        pendingTreasury = address(0);
        pendingTreasuryExecutableAt = 0;
    }

    // ---------------------------------------------------------------- adapter

    /// @dev Called by the market itself; the market only calls this after close.
    function requestResolution(
        bytes32 marketId,
        bytes32 identifier,
        address currency,
        uint256 reward,
        uint128 bond,
        uint64 liveness,
        bytes calldata ancillaryData
    ) external nonReentrant returns (bytes32 requestKey) {
        if (liveness == 0) revert InvalidLiveness();
        // V2.1: junk requests from arbitrary contracts are refused.
        if (factory == address(0) || !IProbexMarketRegistryV3(factory).isRegisteredMarket(msg.sender)) {
            revert UnregisteredMarket();
        }
        if (marketRequest[msg.sender] != bytes32(0)) revert AlreadyRequested();

        requestKey = keccak256(abi.encode(block.chainid, address(this), msg.sender, marketId, ++requestNonce, ancillaryData));
        _requests[requestKey] = Request({
            market: msg.sender,
            marketId: marketId,
            identifier: identifier,
            rewardCurrency: currency,
            reward: reward,
            bond: bond,
            liveness: liveness,
            requestedAt: uint64(block.timestamp),
            proposedAt: 0,
            state: RequestState.REQUESTED,
            proposedPrice: 0,
            settledPrice: 0,
            disputer: address(0)
        });
        marketRequest[msg.sender] = requestKey;

        if (reward > 0) IERC20(currency).safeTransferFrom(msg.sender, address(this), reward);
        emit ResolutionRequested(requestKey, msg.sender, marketId, reward, bond, liveness);
    }

    function proposeOutcome(bytes32 requestKey, int256 price) external nonReentrant {
        if (msg.sender != proposer) revert Unauthorized();
        _requireValidPrice(price);
        Request storage r = _requests[requestKey];
        if (r.state == RequestState.NONE) revert InvalidRequest();
        if (r.state != RequestState.REQUESTED) revert InvalidState();
        // V2.1 (review I2): a proposal must leave its dispute window and the arbiter's window before voidAfter.
        if (block.timestamp + r.liveness + ARBITRATION_WINDOW > IProbexMarketStateViewV3(r.market).voidAfter()) {
            revert TooLateToPropose();
        }

        r.state = RequestState.PROPOSED;
        r.proposedPrice = price;
        r.proposedAt = uint64(block.timestamp);
        emit OutcomeProposed(requestKey, msg.sender, price, uint64(block.timestamp) + r.liveness);
        IProbexOracleConsumerV3(r.market).onOracleProposed(requestKey);
    }

    function disputeOutcome(bytes32 requestKey) external nonReentrant {
        Request storage r = _requests[requestKey];
        if (r.state == RequestState.NONE) revert InvalidRequest();
        if (r.state != RequestState.PROPOSED) revert InvalidState();
        if (block.timestamp >= uint256(r.proposedAt) + r.liveness) revert LivenessExpired();

        r.state = RequestState.DISPUTED;
        r.disputer = msg.sender;
        if (r.bond > 0) bondToken.safeTransferFrom(msg.sender, address(this), r.bond);
        emit OutcomeDisputed(requestKey, msg.sender, r.bond);
        IProbexOracleConsumerV3(r.market).onOracleDisputed(requestKey);
    }

    function arbitrate(bytes32 requestKey, int256 finalPrice) external nonReentrant {
        if (msg.sender != arbiter) revert Unauthorized();
        _requireValidPrice(finalPrice);
        Request storage r = _requests[requestKey];
        if (r.state == RequestState.NONE) revert InvalidRequest();
        if (r.state != RequestState.DISPUTED) revert InvalidState();

        bool disputerWon = finalPrice != r.proposedPrice;
        emit OutcomeArbitrated(requestKey, r.proposedPrice, finalPrice, disputerWon);
        _finalize(requestKey, r, finalPrice);

        if (r.bond > 0) {
            // USDC refuses transfers to a blocked address. The ruling still stands and the bond is held for release.
            if (!bondToken.trySafeTransfer(disputerWon ? r.disputer : treasury, r.bond)) {
                heldBond[requestKey] = r.bond;
                heldBondSince[requestKey] = disputerWon ? uint64(block.timestamp) : type(uint64).max;
                emit DisputeBondHeld(requestKey, r.disputer, r.bond);
            } else if (disputerWon) {
                emit DisputeBondRefunded(requestKey, r.disputer, r.bond);
            } else {
                emit DisputeBondForfeited(requestKey, treasury, r.bond);
            }
        }
    }

    /// @notice Settles an undisputed proposal after liveness. Callable by anyone (including the market).
    function settle(bytes32 requestKey) external nonReentrant returns (int256 price) {
        Request storage r = _requests[requestKey];
        if (r.state == RequestState.NONE) revert InvalidRequest();
        if (r.state != RequestState.PROPOSED) revert InvalidState();
        if (block.timestamp < uint256(r.proposedAt) + r.liveness) revert LivenessNotExpired();

        price = r.proposedPrice;
        _finalize(requestKey, r, price);
    }

    /// @notice Recovery when the market voided (passed voidAfter) before this request settled, for
    /// example a dispute that was not arbitrated in time. V2.1: a posted dispute bond is held for the
    /// arbiter to rule on (releaseHeldBond) instead of being refunded, so a late dispute is not a free
    /// void. Any reward goes to the treasury. Callable by anyone.
    function closeVoided(bytes32 requestKey) external nonReentrant {
        Request storage r = _requests[requestKey];
        if (r.state == RequestState.NONE) revert InvalidRequest();
        if (r.state == RequestState.SETTLED) revert InvalidState();
        if (IProbexMarketStateViewV3(r.market).marketState() != MARKET_STATE_VOIDED) revert InvalidState();

        bool holdBond = r.state == RequestState.DISPUTED && r.bond > 0;
        r.state = RequestState.SETTLED;
        r.settledPrice = UNDETERMINED_PRICE;
        if (holdBond) {
            heldBond[requestKey] = r.bond;
            heldBondSince[requestKey] = uint64(block.timestamp);
            emit DisputeBondHeld(requestKey, r.disputer, r.bond);
        }
        if (r.reward > 0) IERC20(r.rewardCurrency).safeTransfer(treasury, r.reward);
        emit VoidedRequestClosed(requestKey, r.market);
    }

    /// @notice The arbiter rules on a bond held by closeVoided or by a refused transfer in arbitrate: back to the disputer, or to the treasury.
    function releaseHeldBond(bytes32 requestKey, bool toDisputer) external nonReentrant {
        if (msg.sender != arbiter) revert Unauthorized();
        uint256 amount = heldBond[requestKey];
        if (amount == 0) revert InvalidState();
        heldBond[requestKey] = 0;
        address to = toDisputer ? _requests[requestKey].disputer : treasury;
        bondToken.safeTransfer(to, amount);
        emit HeldBondReleased(requestKey, to, amount, toDisputer);
    }

    /// @notice V3 (C5): if the arbiter has not ruled within HELD_BOND_TIMEOUT, anyone can send a held bond back to the
    /// disputer, so a bond is never stuck. The arbiter can still rule at any time before this is called.
    function reclaimHeldBond(bytes32 requestKey) external nonReentrant {
        uint256 amount = heldBond[requestKey];
        if (amount == 0) revert InvalidState();
        if (block.timestamp < uint256(heldBondSince[requestKey]) + HELD_BOND_TIMEOUT) revert HeldBondNotExpired();
        heldBond[requestKey] = 0;
        address to = _requests[requestKey].disputer;
        bondToken.safeTransfer(to, amount);
        emit HeldBondReleased(requestKey, to, amount, true);
    }

    // ---------------------------------------------------------------- views

    function getRequest(bytes32 requestKey) external view returns (Request memory) {
        return _requests[requestKey];
    }

    function isValidPrice(int256 price) public pure returns (bool) {
        return price == YES_PRICE || price == NO_PRICE || price == UNDETERMINED_PRICE;
    }

    // ---------------------------------------------------------------- internal

    function _finalize(bytes32 requestKey, Request storage r, int256 price) private {
        r.state = RequestState.SETTLED;
        r.settledPrice = price;
        if (r.reward > 0) IERC20(r.rewardCurrency).safeTransfer(treasury, r.reward);
        emit RequestSettled(requestKey, r.market, price);
        IProbexOracleConsumerV3(r.market).onOracleSettled(requestKey, price);
    }

    function _requireValidPrice(int256 price) private pure {
        if (!isValidPrice(price)) revert InvalidPrice();
    }
}
