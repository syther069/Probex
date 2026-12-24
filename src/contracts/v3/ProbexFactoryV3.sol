// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {AccessControlDefaultAdminRules} from
    "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {MarketCreationParams, OraclePolicyVersionData} from "./ProbexTypesV3.sol";
import {ProbexCategoryRegistryV3} from "./ProbexCategoryRegistryV3.sol";
import {ProbexOraclePolicyRegistryV3} from "./ProbexOraclePolicyRegistryV3.sol";
import {ProbexProtocolFeeControllerV3} from "./ProbexProtocolFeeControllerV3.sol";
import {ProbexMarketV3} from "./ProbexMarketV3.sol";
import {ProbexPredictionMarketAMMV3} from "./ProbexPredictionMarketAMMV3.sol";
import {ProbexMarketDeployerV3} from "./ProbexMarketDeployerV3.sol";
import {ProbexPredictionMarketAMMDeployerV3} from "./ProbexPredictionMarketAMMDeployerV3.sol";
import {IProbexExposureControllerV3} from "./interfaces/IProbexExposureControllerV3.sol";

interface IProbexOracleAdapterIdentityV3 {
    function oracle() external view returns (address);
}

contract ProbexFactoryV3 is AccessControlDefaultAdminRules, ReentrancyGuard, IProbexExposureControllerV3 {
    /// @dev V2.1: the admin role moves in two steps (begin, then accept) after this delay.
    uint48 public constant ADMIN_TRANSFER_DELAY = 2 days;
    using SafeERC20 for IERC20;

    bytes32 public constant MARKET_CREATOR_ROLE = keccak256("MARKET_CREATOR_ROLE");
    bytes32 public constant RESOLUTION_OPERATOR_ROLE = keccak256("RESOLUTION_OPERATOR_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    uint256 public constant PROTOCOL_VERSION = 2;
    uint256 public constant MAX_CREATE_BATCH = 12;
    uint256 public constant MAX_MAINTENANCE_BATCH = 48;
    uint256 public constant MIN_INITIAL_LIQUIDITY = 1_000;
    /// @dev V2.1 trading cutoff bounds and the arbitration window kept before voidAfter.
    uint64 public constant MIN_TRADING_CUTOFF = 5 minutes;
    uint64 public constant MAX_TRADING_CUTOFF = 24 hours;
    uint64 public constant ARBITRATION_WINDOW = 48 hours;
    /// @dev A market's dispute bond is at most this many times its policy's minimum, so anyone can still afford a dispute.
    uint256 private constant MAX_BOND_MULTIPLE = 10;

    // All values use Arc USDC's 6 decimal places.
    /// @notice V3 (C4): the caps set at deploy are hard limits. The live caps below start there; the pauser can lower
    /// them at once, and the admin can raise them back, never above these, after CAP_RAISE_DELAY.
    uint256 public immutable hardMaxMarketCollateral;
    uint256 public immutable hardMaxProtocolCollateral;
    uint256 public immutable hardMaxInitialLiquidity;
    uint256 public constant CAP_RAISE_DELAY = 2 days;

    uint256 public maxMarketCollateral;
    uint256 public maxProtocolCollateral;
    uint256 public maxInitialLiquidity;

    struct PendingCaps {
        uint256 marketCollateral;
        uint256 protocolCollateral;
        uint256 initialLiquidity;
        uint64 readyAt;
    }

    /// @notice A scheduled raise; readyAt is 0 when none is pending.
    PendingCaps public pendingCaps;
    uint256 public totalOutstandingCollateral;
    mapping(address market => uint256 collateral) public marketOutstandingCollateral;

    IERC20 public immutable collateral;
    ProbexCategoryRegistryV3 public immutable categoryRegistry;
    ProbexOraclePolicyRegistryV3 public immutable oraclePolicyRegistry;
    ProbexProtocolFeeControllerV3 public immutable feeController;
    ProbexMarketDeployerV3 public immutable marketDeployer;
    ProbexPredictionMarketAMMDeployerV3 public immutable ammDeployer;

    bool public globalExposurePaused;
    mapping(address market => bool paused) public marketExposurePaused;
    mapping(bytes32 marketId => address market) public marketById;
    mapping(address market => bool registered) public isRegisteredMarket;
    address[] private _markets;

    error InvalidConfiguration();
    error DuplicateMarket();
    error InvalidBatch();
    error UnsupportedPolicy();
    error FundingMismatch();
    error ExposurePaused();
    error ExposureLimitExceeded();
    error CapRaiseNotReady();
    error BatchOutOfGas();

    event CapsUpdated(uint256 marketCollateral, uint256 protocolCollateral, uint256 initialLiquidity);
    event CapRaiseScheduled(uint256 marketCollateral, uint256 protocolCollateral, uint256 initialLiquidity, uint64 readyAt);
    event CapRaiseCancelled();
    event MarketCreatedV3(
        bytes32 indexed marketId,
        address indexed market,
        address indexed creator,
        address amm,
        uint64 closeTime,
        uint64 voidAfter,
        uint256 initialLiquidity
    );
    event MarketVersionBindings(
        bytes32 indexed marketId,
        uint32 categoryId,
        uint32 categoryVersion,
        uint32 oraclePolicyId,
        uint32 oraclePolicyVersion,
        uint32 feeVersion,
        uint256 protocolVersion,
        uint16 metadataSchemaVersion
    );
    event GlobalExposurePauseChanged(bool paused, address indexed operator);
    event MarketExposurePauseChanged(address indexed market, bool paused, address indexed operator);
    event BatchResolutionAction(address indexed market, bytes4 indexed selector, bool success, bytes returnData);

    constructor(
        address admin,
        address collateral_,
        address categoryRegistry_,
        address oraclePolicyRegistry_,
        address feeController_,
        address marketDeployer_,
        address ammDeployer_,
        uint256 maxMarketCollateral_,
        uint256 maxProtocolCollateral_,
        uint256 maxInitialLiquidity_
    ) AccessControlDefaultAdminRules(ADMIN_TRANSFER_DELAY, admin) {
        if (
            admin == address(0) || collateral_ == address(0) || categoryRegistry_ == address(0)
                || oraclePolicyRegistry_ == address(0) || feeController_ == address(0) || marketDeployer_ == address(0)
                || ammDeployer_ == address(0)
        ) revert InvalidConfiguration();
        if (!_validCaps(maxMarketCollateral_, maxProtocolCollateral_, maxInitialLiquidity_)) revert InvalidConfiguration();
        if (
            collateral_.code.length == 0 || categoryRegistry_.code.length == 0 || oraclePolicyRegistry_.code.length == 0
                || feeController_.code.length == 0 || marketDeployer_.code.length == 0 || ammDeployer_.code.length == 0
        ) revert InvalidConfiguration();
        collateral = IERC20(collateral_);
        categoryRegistry = ProbexCategoryRegistryV3(categoryRegistry_);
        oraclePolicyRegistry = ProbexOraclePolicyRegistryV3(oraclePolicyRegistry_);
        feeController = ProbexProtocolFeeControllerV3(feeController_);
        marketDeployer = ProbexMarketDeployerV3(marketDeployer_);
        ammDeployer = ProbexPredictionMarketAMMDeployerV3(ammDeployer_);
        hardMaxMarketCollateral = maxMarketCollateral_;
        hardMaxProtocolCollateral = maxProtocolCollateral_;
        hardMaxInitialLiquidity = maxInitialLiquidity_;
        maxMarketCollateral = maxMarketCollateral_;
        maxProtocolCollateral = maxProtocolCollateral_;
        maxInitialLiquidity = maxInitialLiquidity_;
        _grantRole(MARKET_CREATOR_ROLE, admin);
        _grantRole(RESOLUTION_OPERATOR_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);
    }

    function createMarket(MarketCreationParams calldata params)
        external
        onlyRole(MARKET_CREATOR_ROLE)
        nonReentrant
        returns (address market, address amm)
    {
        if (globalExposurePaused) revert ExposurePaused();
        return _createMarket(params, msg.sender);
    }

    function createMarkets(MarketCreationParams[] calldata params)
        external
        onlyRole(MARKET_CREATOR_ROLE)
        nonReentrant
        returns (address[] memory markets, address[] memory amms)
    {
        if (globalExposurePaused) revert ExposurePaused();
        uint256 length = params.length;
        if (length == 0 || length > MAX_CREATE_BATCH) revert InvalidBatch();
        markets = new address[](length);
        amms = new address[](length);
        for (uint256 i; i < length; ++i) {
            (markets[i], amms[i]) = _createMarket(params[i], msg.sender);
        }
    }

    /// @notice V3 (C4): lower the caps at once, for example while an incident is looked into. Each cap may only go down
    /// or stay. Cancels any scheduled raise. Existing positions are untouched; only new exposure is checked.
    function lowerCaps(uint256 marketCollateral, uint256 protocolCollateral, uint256 initialLiquidity)
        external
        onlyRole(PAUSER_ROLE)
    {
        if (
            marketCollateral > maxMarketCollateral || protocolCollateral > maxProtocolCollateral
                || initialLiquidity > maxInitialLiquidity || !_validCaps(marketCollateral, protocolCollateral, initialLiquidity)
        ) revert InvalidConfiguration();
        if (pendingCaps.readyAt != 0) {
            delete pendingCaps;
            emit CapRaiseCancelled();
        }
        _setCaps(marketCollateral, protocolCollateral, initialLiquidity);
    }

    /// @notice V3 (C4): schedule new caps, applied by applyCapRaise after CAP_RAISE_DELAY. Never above the hard limits.
    /// Replaces any earlier schedule.
    function scheduleCapRaise(uint256 marketCollateral, uint256 protocolCollateral, uint256 initialLiquidity)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        if (
            marketCollateral > hardMaxMarketCollateral || protocolCollateral > hardMaxProtocolCollateral
                || initialLiquidity > hardMaxInitialLiquidity || !_validCaps(marketCollateral, protocolCollateral, initialLiquidity)
        ) revert InvalidConfiguration();
        uint64 readyAt = uint64(block.timestamp + CAP_RAISE_DELAY);
        pendingCaps = PendingCaps(marketCollateral, protocolCollateral, initialLiquidity, readyAt);
        emit CapRaiseScheduled(marketCollateral, protocolCollateral, initialLiquidity, readyAt);
    }

    function applyCapRaise() external onlyRole(DEFAULT_ADMIN_ROLE) {
        PendingCaps memory pending = pendingCaps;
        if (pending.readyAt == 0 || block.timestamp < pending.readyAt) revert CapRaiseNotReady();
        delete pendingCaps;
        _setCaps(pending.marketCollateral, pending.protocolCollateral, pending.initialLiquidity);
    }

    function cancelCapRaise() external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (pendingCaps.readyAt == 0) revert CapRaiseNotReady();
        delete pendingCaps;
        emit CapRaiseCancelled();
    }

    function setGlobalExposurePaused(bool paused) external onlyRole(PAUSER_ROLE) {
        globalExposurePaused = paused;
        emit GlobalExposurePauseChanged(paused, msg.sender);
    }

    function setMarketExposurePaused(address market, bool paused) external onlyRole(PAUSER_ROLE) {
        if (!isRegisteredMarket[market]) revert InvalidConfiguration();
        marketExposurePaused[market] = paused;
        emit MarketExposurePauseChanged(market, paused, msg.sender);
    }

    function isExposurePaused(address market) external view returns (bool) {
        return globalExposurePaused || marketExposurePaused[market];
    }

    function increaseExposure(address market, uint256 amount) external {
        if (msg.sender != market || !isRegisteredMarket[market]) revert InvalidConfiguration();
        uint256 marketTotal = marketOutstandingCollateral[market] + amount;
        uint256 protocolTotal = totalOutstandingCollateral + amount;
        if (marketTotal > maxMarketCollateral || protocolTotal > maxProtocolCollateral) {
            revert ExposureLimitExceeded();
        }
        marketOutstandingCollateral[market] = marketTotal;
        totalOutstandingCollateral = protocolTotal;
    }

    function decreaseExposure(address market, uint256 amount) external {
        if (msg.sender != market || !isRegisteredMarket[market]) revert InvalidConfiguration();
        uint256 marketTotal = marketOutstandingCollateral[market];
        uint256 protocolTotal = totalOutstandingCollateral;
        if (amount > marketTotal || amount > protocolTotal) revert InvalidConfiguration();
        unchecked {
            marketOutstandingCollateral[market] = marketTotal - amount;
            totalOutstandingCollateral = protocolTotal - amount;
        }
    }

    function batchRequestResolution(address[] calldata markets) external onlyRole(RESOLUTION_OPERATOR_ROLE) {
        _runBatch(markets, ProbexMarketV3.requestResolution.selector);
    }

    function batchSettleResolution(address[] calldata markets) external {
        _runBatch(markets, ProbexMarketV3.settleResolution.selector);
    }

    function batchSyncState(address[] calldata markets) external {
        _runBatch(markets, ProbexMarketV3.syncState.selector);
    }

    /// @notice Close markets before their scheduled close (their venue settled early). Operator only.
    /// V3 (C3): one reason hash per market; markets created without allowsEarlyClose refuse and are reported as failed.
    function batchCloseEarly(address[] calldata markets, bytes32[] calldata reasonHashes)
        external
        onlyRole(RESOLUTION_OPERATOR_ROLE)
    {
        uint256 length = markets.length;
        if (length == 0 || length > MAX_MAINTENANCE_BATCH || reasonHashes.length != length) revert InvalidBatch();
        bytes4 selector = ProbexMarketV3.closeEarly.selector;
        for (uint256 i; i < length; ++i) {
            address market = markets[i];
            if (!isRegisteredMarket[market]) {
                emit BatchResolutionAction(market, selector, false, bytes("UNREGISTERED_MARKET"));
                continue;
            }
            _callMarket(market, selector, abi.encodeCall(ProbexMarketV3.closeEarly, (reasonHashes[i])));
        }
    }

    function batchVoidExpired(address[] calldata markets) external onlyRole(RESOLUTION_OPERATOR_ROLE) {
        _runBatch(markets, ProbexMarketV3.voidExpiredMarket.selector);
    }

    function marketCount() external view returns (uint256) {
        return _markets.length;
    }

    function marketAt(uint256 index) external view returns (address) {
        return _markets[index];
    }

    function allMarkets() external view returns (address[] memory) {
        return _markets;
    }

    function _createMarket(MarketCreationParams calldata params, address creator)
        private
        returns (address marketAddress, address ammAddress)
    {
        if (marketById[params.marketId] != address(0)) revert DuplicateMarket();
        if (params.initialLiquidity > 0 && params.initialLiquidity <= MIN_INITIAL_LIQUIDITY) {
            revert InvalidConfiguration();
        }
        if (params.initialLiquidity > maxInitialLiquidity) revert ExposureLimitExceeded();
        if (
            params.tradingCutoff < MIN_TRADING_CUTOFF || params.tradingCutoff > MAX_TRADING_CUTOFF
                || params.closeTime <= block.timestamp + params.tradingCutoff
                || params.voidAfter < params.closeTime + params.liveness + ARBITRATION_WINDOW
        ) revert InvalidConfiguration();
        if (!categoryRegistry.isActive(params.categoryId, params.categoryVersion)) revert InvalidConfiguration();
        if (!oraclePolicyRegistry.isActive(params.oraclePolicyId, params.oraclePolicyVersion)) {
            revert InvalidConfiguration();
        }
        OraclePolicyVersionData memory policy =
            oraclePolicyRegistry.getVersion(params.oraclePolicyId, params.oraclePolicyVersion);
        if (
            policy.bondCurrency != address(collateral) || params.liveness < policy.minLiveness
                || params.liveness > policy.maxLiveness || params.proposerBond < policy.minBond
                || params.proposerBond > policy.minBond * MAX_BOND_MULTIPLE || policy.adapter.code.length == 0 || IProbexOracleAdapterIdentityV3(policy.adapter).oracle() != policy.oracle
        ) revert UnsupportedPolicy();

        uint32 feeVersion = feeController.latestFeeVersion();
        (uint16 protocolFeeBps, uint16 lpFeeBps, bool feeExists) = feeController.feeVersions(feeVersion);
        if (!feeExists) revert InvalidConfiguration();

        bytes32 salt = keccak256(abi.encode(block.chainid, params.marketId));
        ProbexMarketV3 market = ProbexMarketV3(
            marketDeployer.deploy(
                params, address(collateral), policy.adapter, policy.identifier, feeVersion, protocolFeeBps,
                address(feeController), salt
            )
        );
        ProbexPredictionMarketAMMV3 amm = ProbexPredictionMarketAMMV3(
            // V2.1: the protocol fee is taken in USDC by the market on mint; the AMM keeps the LP fee only.
            ammDeployer.deploy(address(market), address(feeController), 0, lpFeeBps)
        );
        market.setAmm(address(amm));

        marketAddress = address(market);
        ammAddress = address(amm);
        marketById[params.marketId] = marketAddress;
        isRegisteredMarket[marketAddress] = true;
        _markets.push(marketAddress);

        uint256 funding = uint256(params.oracleReward) + uint256(params.initialLiquidity);
        if (funding > 0) {
            uint256 beforeBalance = collateral.balanceOf(address(this));
            collateral.safeTransferFrom(creator, address(this), funding);
            if (collateral.balanceOf(address(this)) - beforeBalance != funding) revert FundingMismatch();
        }
        if (params.oracleReward > 0) collateral.safeTransfer(marketAddress, params.oracleReward);
        if (params.initialLiquidity > 0) {
            collateral.forceApprove(marketAddress, params.initialLiquidity);
            amm.seedFromFactory(params.initialLiquidity, creator);
        }

        _emitMarketCreated(params, creator, marketAddress, ammAddress, feeVersion);
    }

    function _validCaps(uint256 marketCollateral, uint256 protocolCollateral, uint256 initialLiquidity)
        private
        pure
        returns (bool)
    {
        return marketCollateral != 0 && protocolCollateral >= marketCollateral && initialLiquidity <= marketCollateral;
    }

    function _setCaps(uint256 marketCollateral, uint256 protocolCollateral, uint256 initialLiquidity) private {
        maxMarketCollateral = marketCollateral;
        maxProtocolCollateral = protocolCollateral;
        maxInitialLiquidity = initialLiquidity;
        emit CapsUpdated(marketCollateral, protocolCollateral, initialLiquidity);
    }

    function _runBatch(address[] calldata markets, bytes4 selector) private {
        uint256 length = markets.length;
        if (length == 0 || length > MAX_MAINTENANCE_BATCH) revert InvalidBatch();
        for (uint256 i; i < length; ++i) {
            address market = markets[i];
            if (!isRegisteredMarket[market]) {
                emit BatchResolutionAction(market, selector, false, bytes("UNREGISTERED_MARKET"));
                continue;
            }
            _callMarket(market, selector, abi.encodeWithSelector(selector));
        }
    }

    /// @dev A market that refuses is reported and the batch goes on. A call that failed after using most of the gas ran
    /// out of it, so the whole batch reverts: a gas estimate then always covers the work. Each call keeps back 1/64 of
    /// its gas, so running out up to 8 calls deep leaves less than 1/8. A refusal leaves more, given enough gas.
    function _callMarket(address market, bytes4 selector, bytes memory data) private {
        uint256 gasBefore = gasleft();
        (bool success, bytes memory result) = market.call(data);
        if (!success && gasleft() < gasBefore / 8) revert BatchOutOfGas();
        emit BatchResolutionAction(market, selector, success, result);
    }

    function _emitMarketCreated(
        MarketCreationParams calldata params,
        address creator,
        address market,
        address amm,
        uint32 feeVersion
    ) private {
        emit MarketCreatedV3(
            params.marketId, market, creator, amm, params.closeTime, params.voidAfter, params.initialLiquidity
        );
        emit MarketVersionBindings(
            params.marketId,
            params.categoryId,
            params.categoryVersion,
            params.oraclePolicyId,
            params.oraclePolicyVersion,
            feeVersion,
            PROTOCOL_VERSION,
            params.metadataSchemaVersion
        );
    }
}
