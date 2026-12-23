// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {MarketCreationParams, MarketState, OracleState, BinaryOutcome} from "./ProbexTypesV3.sol";
import {ProbexOutcomeTokenV3} from "./ProbexOutcomeTokenV3.sol";
import {IProbexOracleAdapterV3} from "./interfaces/IProbexOracleAdapterV3.sol";
import {IProbexExposureControllerV3} from "./interfaces/IProbexExposureControllerV3.sol";
import {IProbexOracleConsumerV3} from "./interfaces/IProbexOracleConsumerV3.sol";
import {IProbexProtocolFeeControllerV3} from "./interfaces/IProbexProtocolFeeControllerV3.sol";

contract ProbexMarketV3 is ReentrancyGuard, IProbexOracleConsumerV3 {
    using SafeERC20 for IERC20;

    uint16 public constant PROTOCOL_VERSION = 2;
    int256 public constant YES_PRICE = 1e18;
    int256 public constant NO_PRICE = 0;
    int256 public constant UNDETERMINED_PRICE = 5e17;
    uint256 public constant MAX_METADATA_URI_BYTES = 768;
    uint256 public constant MAX_ANCILLARY_DATA_BYTES = 4_096;
    /// @dev V2.1: voidAfter leaves the arbiter this long after the dispute window (no free void by a late dispute).
    uint64 public constant ARBITRATION_WINDOW = 48 hours;
    uint256 public constant BPS = 10_000;

    bytes32 public immutable marketId;
    uint16 public immutable metadataSchemaVersion;
    uint32 public immutable categoryId;
    uint32 public immutable categoryVersion;
    uint32 public immutable oraclePolicyId;
    uint32 public immutable oraclePolicyVersion;
    uint32 public immutable feeVersion;
    /// @dev V2.1: the protocol fee is paid in USDC on mint (N pairs cost N + fee), not in outcome tokens on swaps.
    uint16 public immutable protocolFeeBps;
    IProbexProtocolFeeControllerV3 public immutable feeController;
    uint64 public immutable closeTime;
    uint64 public immutable liveness;
    uint64 public immutable voidAfter;
    /// @dev V2.1: seconds before closeTime when trading stops (the answer is close to known near close).
    uint64 public immutable tradingCutoff;
    uint128 public immutable proposerBond;
    uint128 public immutable oracleReward;
    bytes32 public immutable termsHash;
    bytes32 public immutable resolutionSourceHash;
    bytes32 public immutable ancillaryDataHash;
    bool public immutable thesisPredictsYes;
    /// @notice V3 (C3): set at creation. Only these markets may be closed before closeTime.
    bool public immutable allowsEarlyClose;
    address public immutable factory;
    IERC20 public immutable collateral;
    IProbexOracleAdapterV3 public immutable oracleAdapter;
    bytes32 public immutable oracleIdentifier;
    ProbexOutcomeTokenV3 public immutable yesToken;
    ProbexOutcomeTokenV3 public immutable noToken;

    string public metadataURI;
    bytes public ancillaryData;
    address public amm;
    MarketState private _marketState;
    OracleState public oracleState;
    BinaryOutcome public outcome;
    bytes32 public oracleRequestKey;
    uint64 public resolutionRequestedAt;
    uint256 public collateralLiability;
    uint64 public resolvedAt;
    /// @dev V2.1: set when the operator closes the market early (its venue settled before closeTime).
    uint64 public closedEarlyAt;
    /// @notice V3 (C3): hash of the published reason for an early close, for example the venue's settlement notice.
    bytes32 public closeReasonHash;

    error InvalidConfiguration();
    error InvalidState();
    error InvalidAmount();
    error Unauthorized();
    error ExposurePaused();
    error ResolutionNotReady();
    error Insolvent();
    error TradingClosed();
    error EarlyCloseNotAllowed();

    event MarketInitialized(
        bytes32 indexed marketId,
        address indexed market,
        address indexed factory,
        address collateral,
        address yesToken,
        address noToken,
        uint64 closeTime
    );
    event MarketPolicyCommitted(
        bytes32 indexed marketId,
        uint32 categoryId,
        uint32 categoryVersion,
        uint32 oraclePolicyId,
        uint32 oraclePolicyVersion,
        uint32 feeVersion,
        uint16 metadataSchemaVersion
    );
    event MarketTermsCommitted(
        bytes32 indexed marketId,
        bytes32 termsHash,
        bytes32 resolutionSourceHash,
        bytes32 ancillaryDataHash,
        string metadataURI
    );
    event AmmConfigured(bytes32 indexed marketId, address indexed amm);
    event PositionsMinted(bytes32 indexed marketId, address indexed payer, address indexed recipient, uint256 amount);
    event PairsRedeemed(bytes32 indexed marketId, address indexed account, uint256 amount);
    event MarketClosed(bytes32 indexed marketId, uint64 closedAt);
    event MarketClosedEarly(bytes32 indexed marketId, uint64 closedAt, uint64 scheduledCloseTime, bytes32 reasonHash);
    event ResolutionRequested(bytes32 indexed marketId, bytes32 indexed requestKey, uint64 requestedAt);
    event ResolutionProposed(bytes32 indexed marketId, bytes32 indexed requestKey);
    event ResolutionDisputed(bytes32 indexed marketId, bytes32 indexed requestKey);
    event MarketResolved(
        bytes32 indexed marketId, bytes32 indexed requestKey, BinaryOutcome outcome, uint64 resolvedAt
    );
    event MarketVoided(bytes32 indexed marketId, uint64 voidedAt);
    event WinningsRedeemed(bytes32 indexed marketId, address indexed account, BinaryOutcome outcome, uint256 amount);
    event VoidRedemption(
        bytes32 indexed marketId, address indexed account, uint256 yesAmount, uint256 noAmount, uint256 payout
    );

    constructor(
        MarketCreationParams memory params,
        address collateral_,
        address oracleAdapter_,
        bytes32 oracleIdentifier_,
        uint32 feeVersion_,
        uint16 protocolFeeBps_,
        address feeController_,
        address factory_
    ) {
        if (
            params.marketId == bytes32(0) || params.metadataSchemaVersion == 0 || params.categoryId == 0
                || params.categoryVersion == 0 || params.oraclePolicyId == 0 || params.oraclePolicyVersion == 0
                || collateral_ == address(0) || oracleAdapter_ == address(0) || factory_ == address(0)
                || feeController_ == address(0) || protocolFeeBps_ >= BPS
                || params.closeTime <= block.timestamp + params.tradingCutoff
                || params.voidAfter < params.closeTime + params.liveness + ARBITRATION_WINDOW
                || params.termsHash == bytes32(0) || params.resolutionSourceHash == bytes32(0)
                || bytes(params.metadataURI).length == 0 || bytes(params.metadataURI).length > MAX_METADATA_URI_BYTES
                || params.ancillaryData.length == 0 || params.ancillaryData.length > MAX_ANCILLARY_DATA_BYTES
        ) revert InvalidConfiguration();
        if (IERC20Metadata(collateral_).decimals() != 6) revert InvalidConfiguration();

        factory = factory_;
        marketId = params.marketId;
        metadataSchemaVersion = params.metadataSchemaVersion;
        categoryId = params.categoryId;
        categoryVersion = params.categoryVersion;
        oraclePolicyId = params.oraclePolicyId;
        oraclePolicyVersion = params.oraclePolicyVersion;
        feeVersion = feeVersion_;
        protocolFeeBps = protocolFeeBps_;
        feeController = IProbexProtocolFeeControllerV3(feeController_);
        closeTime = params.closeTime;
        liveness = params.liveness;
        voidAfter = params.voidAfter;
        tradingCutoff = params.tradingCutoff;
        proposerBond = params.proposerBond;
        oracleReward = params.oracleReward;
        termsHash = params.termsHash;
        resolutionSourceHash = params.resolutionSourceHash;
        ancillaryDataHash = keccak256(params.ancillaryData);
        thesisPredictsYes = params.thesisPredictsYes;
        allowsEarlyClose = params.allowsEarlyClose;
        metadataURI = params.metadataURI;
        ancillaryData = params.ancillaryData;
        collateral = IERC20(collateral_);
        oracleAdapter = IProbexOracleAdapterV3(oracleAdapter_);
        oracleIdentifier = oracleIdentifier_;
        _marketState = MarketState.OPEN;

        string memory suffix = _shortHex(params.marketId);
        yesToken = new ProbexOutcomeTokenV3("Probex YES", string.concat("YES-", suffix), 6, address(this));
        noToken = new ProbexOutcomeTokenV3("Probex NO", string.concat("NO-", suffix), 6, address(this));

        emit MarketInitialized(
            params.marketId, address(this), factory_, collateral_, address(yesToken), address(noToken), params.closeTime
        );
        emit MarketPolicyCommitted(
            params.marketId,
            params.categoryId,
            params.categoryVersion,
            params.oraclePolicyId,
            params.oraclePolicyVersion,
            feeVersion_,
            params.metadataSchemaVersion
        );
        emit MarketTermsCommitted(
            params.marketId,
            params.termsHash,
            params.resolutionSourceHash,
            keccak256(params.ancillaryData),
            params.metadataURI
        );
    }

    modifier onlyOracleAdapter() {
        if (msg.sender != address(oracleAdapter)) revert Unauthorized();
        _;
    }

    function setAmm(address amm_) external {
        if (msg.sender != factory || amm != address(0) || amm_ == address(0)) revert Unauthorized();
        amm = amm_;
        emit AmmConfigured(marketId, amm_);
    }

    function marketState() public view returns (MarketState) {
        if (_marketState == MarketState.OPEN && block.timestamp >= closeTime) return MarketState.CLOSED;
        return _marketState;
    }

    function marketStateIsOpen() external view returns (bool) {
        return marketState() == MarketState.OPEN;
    }

    /// @notice True while new exposure can be taken: the market is open, not paused, and before the trading cutoff.
    function tradingOpen() public view returns (bool) {
        return marketState() == MarketState.OPEN && block.timestamp + tradingCutoff < closeTime && !exposurePaused();
    }

    /// @notice The factory (resolution operator) closes the market before closeTime, for example when the venue a
    /// mirrored market follows has already settled. Resolution can then be requested at once; voidAfter is unchanged.
    /// V3 (C3): only for markets created with allowsEarlyClose, and with the hash of a published reason.
    function closeEarly(bytes32 reasonHash) external {
        if (msg.sender != factory) revert Unauthorized();
        if (!allowsEarlyClose) revert EarlyCloseNotAllowed();
        if (reasonHash == bytes32(0)) revert InvalidConfiguration();
        _syncClosed();
        if (_marketState != MarketState.OPEN) revert InvalidState();
        _marketState = MarketState.CLOSED;
        closedEarlyAt = uint64(block.timestamp);
        closeReasonHash = reasonHash;
        emit MarketClosedEarly(marketId, closedEarlyAt, closeTime, reasonHash);
        emit MarketClosed(marketId, closedEarlyAt);
    }

    function exposurePaused() public view returns (bool) {
        return IProbexExposureControllerV3(factory).isExposurePaused(address(this));
    }

    function syncState() public returns (MarketState state) {
        _syncClosed();
        return _marketState;
    }

    /// @notice USDC protocol fee charged on top of minting `amount` pairs.
    function protocolFeeFor(uint256 amount) public view returns (uint256) {
        // Review M4: round up, so splitting a mint into dust never avoids the fee.
        return Math.mulDiv(amount, protocolFeeBps, BPS, Math.Rounding.Ceil);
    }

    /// @notice Mints `amount` YES + `amount` NO to `recipient`. The payer sends `amount + protocolFeeFor(amount)` USDC.
    function mintPositions(uint256 amount, address recipient) external nonReentrant {
        _mintPositions(msg.sender, recipient, amount, true);
    }

    /// @dev The AMM's seeding mint (factory liquidity) carries no protocol fee.
    function mintPositionsFor(address payer, address recipient, uint256 amount) external nonReentrant {
        if (msg.sender != amm) revert Unauthorized();
        _mintPositions(payer, recipient, amount, false);
    }

    function redeemPairs(uint256 amount, address recipient) external nonReentrant {
        if (amount == 0 || recipient == address(0)) revert InvalidAmount();
        MarketState state = marketState();
        if (state == MarketState.RESOLVED || state == MarketState.VOIDED) revert InvalidState();
        yesToken.burnFromMarket(msg.sender, amount);
        noToken.burnFromMarket(msg.sender, amount);
        collateralLiability -= amount;
        IProbexExposureControllerV3(factory).decreaseExposure(address(this), amount);
        collateral.safeTransfer(recipient, amount);
        emit PairsRedeemed(marketId, msg.sender, amount);
    }

    function requestResolution() external nonReentrant returns (bytes32 requestKey) {
        _syncClosed();
        if (
            _marketState != MarketState.CLOSED || oracleState != OracleState.NONE
                || block.timestamp + liveness > voidAfter
        ) {
            revert InvalidState();
        }
        if (collateral.balanceOf(address(this)) < collateralLiability + oracleReward) revert Insolvent();
        if (oracleReward > 0) collateral.forceApprove(address(oracleAdapter), oracleReward);
        requestKey = oracleAdapter.requestResolution(
            marketId, oracleIdentifier, address(collateral), oracleReward, proposerBond, liveness, ancillaryData
        );
        oracleRequestKey = requestKey;
        resolutionRequestedAt = uint64(block.timestamp);
        oracleState = OracleState.REQUESTED;
        emit ResolutionRequested(marketId, requestKey, resolutionRequestedAt);
    }

    function settleResolution() external {
        if (oracleState == OracleState.NONE || oracleState == OracleState.SETTLED) revert InvalidState();
        oracleAdapter.settle(oracleRequestKey);
    }

    function voidExpiredMarket() external {
        _syncClosed();
        if (_marketState != MarketState.CLOSED || block.timestamp < voidAfter) revert ResolutionNotReady();
        // Review I1: a proposal always ends its liveness before voidAfter, so a PROPOSED result can be settled;
        // the losing side must not void it. A dispute the arbiter has not ruled on by voidAfter still voids.
        if (oracleState == OracleState.PROPOSED) revert ResolutionNotReady();
        _marketState = MarketState.VOIDED;
        outcome = BinaryOutcome.UNDETERMINED;
        resolvedAt = uint64(block.timestamp);
        emit MarketVoided(marketId, resolvedAt);
    }

    function onOracleProposed(bytes32 requestKey) external onlyOracleAdapter {
        if (_marketState == MarketState.VOIDED) return;
        _validateRequest(requestKey);
        if (oracleState != OracleState.REQUESTED) revert InvalidState();
        oracleState = OracleState.PROPOSED;
        emit ResolutionProposed(marketId, requestKey);
    }

    function onOracleDisputed(bytes32 requestKey) external onlyOracleAdapter {
        if (_marketState == MarketState.VOIDED) return;
        _validateRequest(requestKey);
        if (oracleState != OracleState.REQUESTED && oracleState != OracleState.PROPOSED) revert InvalidState();
        oracleState = OracleState.DISPUTED;
        emit ResolutionDisputed(marketId, requestKey);
    }

    function onOracleSettled(bytes32 requestKey, int256 settledPrice) external onlyOracleAdapter {
        if (_marketState == MarketState.VOIDED) return;
        _validateRequest(requestKey);
        if (oracleState == OracleState.NONE || oracleState == OracleState.SETTLED) revert InvalidState();

        BinaryOutcome finalOutcome;
        if (settledPrice == YES_PRICE) finalOutcome = BinaryOutcome.YES;
        else if (settledPrice == NO_PRICE) finalOutcome = BinaryOutcome.NO;
        else if (settledPrice == UNDETERMINED_PRICE) finalOutcome = BinaryOutcome.UNDETERMINED;
        else revert InvalidConfiguration();

        oracleState = OracleState.SETTLED;
        outcome = finalOutcome;
        resolvedAt = uint64(block.timestamp);
        _marketState = finalOutcome == BinaryOutcome.UNDETERMINED ? MarketState.VOIDED : MarketState.RESOLVED;
        emit MarketResolved(marketId, requestKey, finalOutcome, resolvedAt);
    }

    function redeemWinning(uint256 amount, address recipient) external nonReentrant {
        if (_marketState != MarketState.RESOLVED || amount == 0 || recipient == address(0)) revert InvalidState();
        if (outcome == BinaryOutcome.YES) yesToken.burnFromMarket(msg.sender, amount);
        else if (outcome == BinaryOutcome.NO) noToken.burnFromMarket(msg.sender, amount);
        else revert InvalidState();
        collateralLiability -= amount;
        IProbexExposureControllerV3(factory).decreaseExposure(address(this), amount);
        collateral.safeTransfer(recipient, amount);
        emit WinningsRedeemed(marketId, msg.sender, outcome, amount);
    }

    /// @notice After a void, each YES and each NO token is worth half a USDC unit: the payout is
    /// (yesAmount + noAmount) / 2. With an odd total, the last half unit (1e-6 USDC) rounds down and stays in the
    /// market (known issue, documented for the audit).
    function redeemVoided(uint256 yesAmount, uint256 noAmount, address recipient) external nonReentrant {
        if (_marketState != MarketState.VOIDED || recipient == address(0) || yesAmount + noAmount == 0) {
            revert InvalidState();
        }
        uint256 payout = (yesAmount + noAmount) / 2;
        if (payout == 0) revert InvalidAmount();
        if (yesAmount > 0) yesToken.burnFromMarket(msg.sender, yesAmount);
        if (noAmount > 0) noToken.burnFromMarket(msg.sender, noAmount);
        collateralLiability -= payout;
        IProbexExposureControllerV3(factory).decreaseExposure(address(this), payout);
        collateral.safeTransfer(recipient, payout);
        emit VoidRedemption(marketId, msg.sender, yesAmount, noAmount, payout);
    }

    function _mintPositions(address payer, address recipient, uint256 amount, bool chargeFee) private {
        if (amount == 0 || payer == address(0) || recipient == address(0)) revert InvalidAmount();
        if (marketState() != MarketState.OPEN) revert InvalidState();
        if (block.timestamp + tradingCutoff >= closeTime) revert TradingClosed();
        if (exposurePaused()) revert ExposurePaused();
        IProbexExposureControllerV3(factory).increaseExposure(address(this), amount);
        uint256 fee = chargeFee ? protocolFeeFor(amount) : 0;
        collateral.safeTransferFrom(payer, address(this), amount + fee);
        if (fee > 0) {
            collateral.forceApprove(address(feeController), fee);
            feeController.depositFee(address(collateral), fee);
        }
        collateralLiability += amount;
        yesToken.mint(recipient, amount);
        noToken.mint(recipient, amount);
        emit PositionsMinted(marketId, payer, recipient, amount);
    }

    function _syncClosed() private {
        if (_marketState == MarketState.OPEN && block.timestamp >= closeTime) {
            _marketState = MarketState.CLOSED;
            emit MarketClosed(marketId, uint64(block.timestamp));
        }
    }

    function _validateRequest(bytes32 requestKey) private view {
        if (requestKey == bytes32(0) || requestKey != oracleRequestKey) revert Unauthorized();
    }

    function _shortHex(bytes32 value) private pure returns (string memory) {
        bytes16 alphabet = "0123456789abcdef";
        bytes memory out = new bytes(8);
        for (uint256 i; i < 4; ++i) {
            uint8 b = uint8(value[i]);
            out[i * 2] = alphabet[b >> 4];
            out[i * 2 + 1] = alphabet[b & 0x0f];
        }
        return string(out);
    }
}
