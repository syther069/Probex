use alloy_primitives::{Address, B256, Signature, U256};
use alloy_sol_types::{Eip712Domain, SolStruct, eip712_domain, sol};

use crate::{LOT, cost};

sol! {
    /// The fixed terms of a market (src/contracts/exchange/ExchangeTypes.sol). Its id is the hash of these fields.
    #[derive(Debug, PartialEq, Eq)]
    struct Market {
        bytes32 termsHash;
        uint64 tradingEnds;
        uint64 closeTime;
        uint64 cancelTime;
        uint64 disputeWindow;
        uint128 bond;
        uint16 feeBps;
    }

    /// What a user signs.
    #[derive(Debug, PartialEq, Eq)]
    struct Order {
        address wallet;
        bytes32 marketId;
        bool buy;
        bool yes;
        uint8 priceCents;
        uint128 amount;
        uint16 maxFeeBps;
        uint64 expiry;
        uint64 epoch;
        uint256 salt;
    }

    /// The part of ProbexExchange.sol the server uses.
    #[derive(Debug)]
    #[allow(clippy::too_many_arguments)]
    interface Exchange {
        error OrderRefused(uint8 reason);
        error NothingMatched();
        error Paused();
        error TooLate();
        error WrongStatus();
        error OutOfGas();

        struct MarketState {
            uint40 closeTime;
            uint40 cancelTime;
            uint32 disputeWindow;
            uint40 proposedAt;
            uint40 bondHeldAt;
            uint8 status;
            uint8 outcome;
            uint128 locked;
            uint128 bond;
            address disputer;
        }

        event Matched(
            bytes32 indexed marketId, address indexed maker, address indexed taker, bytes32 makerHash, bytes32 takerHash,
            bool makerBuys, bool makerYes, bool takerBuys, bool takerYes, uint8 priceCents, uint256 amount, uint256 takerFee
        );
        event Merged(bytes32 indexed marketId, address indexed wallet, uint256 amount);
        event PaidOut(bytes32 indexed marketId, address indexed wallet, uint256 yes, uint256 no, uint256 usdc);
        event PaymentHeld(address indexed wallet, uint256 usdc);
        event UnpaidSent(address indexed wallet, uint256 usdc);
        event OrderCancelled(bytes32 indexed orderHash, address indexed wallet);
        event AllOrdersCancelled(address indexed wallet, uint64 epoch);
        event TreasuryChanged(address indexed previous, address indexed current);
        event OutcomeProposed(bytes32 indexed marketId, uint8 outcome, uint64 disputeUntil, address indexed proposer);
        event OutcomeDisputed(bytes32 indexed marketId, address indexed disputer, uint128 bond);
        event OutcomeFinal(bytes32 indexed marketId, uint8 outcome);
        event BondLost(bytes32 indexed marketId, address indexed disputer, uint128 bond);
        event FeesSent(address indexed treasury, uint256 usdc);

        function matchOrders(Market terms, Order taker, bytes takerSignature, Order[] makers, bytes[] makerSignatures) external;
        function payOut(bytes32 marketId, address[] wallets) external;
        function filled(bytes32 orderHash) external view returns (uint256);
        function epochOf(address wallet) external view returns (uint64);
        function market(bytes32 marketId) external view returns (MarketState);
        function positions(bytes32 marketId, address wallet) external view returns (uint128 yes, uint128 no);
        function unpaid(address wallet) external view returns (uint256);
        function limits() external view returns (uint128 order, uint128 market, uint128 total);
        function totalLocked() external view returns (uint256);
        function totalBonds() external view returns (uint256);
        function totalUnpaid() external view returns (uint256);
        function feesOwed() external view returns (uint256);
        function paused() external view returns (bool);
        function marketPaused(bytes32 marketId) external view returns (bool);
        function hasRole(bytes32 role, address account) external view returns (bool);
        function usdc() external view returns (address);
        function digestOf(Order order) external view returns (bytes32);
    }

    /// Asks the server to take an order off its list. The contract does not know this type, so it is worth nothing there.
    #[derive(Debug, PartialEq, Eq)]
    struct Cancel {
        bytes32 orderHash;
    }
}

/// Why an order cannot be filled. The numbers are the contract's `Refusal`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Refusal {
    WrongMarket = 1,
    BadAmount,
    BadPrice,
    TooLarge,
    Expired,
    Cancelled,
    Filled,
    FeeTooHigh,
    SameWallet,
    NoCross,
    Limit,
    NoTokens,
    BadSignature,
    NoUsdc,
}

impl Refusal {
    pub const ALL: [Self; 14] = [
        Self::WrongMarket,
        Self::BadAmount,
        Self::BadPrice,
        Self::TooLarge,
        Self::Expired,
        Self::Cancelled,
        Self::Filled,
        Self::FeeTooHigh,
        Self::SameWallet,
        Self::NoCross,
        Self::Limit,
        Self::NoTokens,
        Self::BadSignature,
        Self::NoUsdc,
    ];

    pub fn from_contract(number: u8) -> Option<Self> {
        Self::ALL.into_iter().find(|r| *r as u8 == number)
    }
}

pub fn domain(chain_id: u64, exchange: Address) -> Eip712Domain {
    eip712_domain! { name: "Probex Exchange", version: "1", chain_id: chain_id, verifying_contract: exchange, }
}

pub fn market_id(market: &Market) -> B256 {
    market.eip712_hash_struct()
}

/// The key of an order in the contract.
pub fn order_hash(order: &Order) -> B256 {
    order.eip712_hash_struct()
}

/// What the wallet signs.
pub fn order_digest(order: &Order, domain: &Eip712Domain) -> B256 {
    order.eip712_signing_hash(domain)
}

pub fn cancel_digest(order_hash: B256, domain: &Eip712Domain) -> B256 {
    Cancel { orderHash: order_hash }.eip712_signing_hash(domain)
}

/// The wallet that made a 65 byte signature. As strict as the contract: only the low half of `s`, and 27 or 28 at the end.
pub fn signer_of(digest: B256, signature: &[u8]) -> Option<Address> {
    let bytes: &[u8; 65] = signature.try_into().ok()?;
    let odd = match bytes[64] {
        27 => false,
        28 => true,
        _ => return None,
    };
    let (r, s) = (U256::from_be_slice(&bytes[..32]), U256::from_be_slice(&bytes[32..64]));
    let signature = Signature::new(r, s, odd);
    if signature.normalize_s().is_some() {
        return None;
    }
    signature.recover_address_from_prehash(&digest).ok()
}

/// The checks of the contract that need only the order itself. `now` and `epoch` come from Arc.
pub fn check_order(order: &Order, market: B256, order_limit: u128, now: u64, epoch: u64) -> Result<(), Refusal> {
    if order.marketId != market {
        return Err(Refusal::WrongMarket);
    }
    if order.priceCents == 0 || order.priceCents > 99 {
        return Err(Refusal::BadPrice);
    }
    if order.amount == 0 || !order.amount.is_multiple_of(LOT) {
        return Err(Refusal::BadAmount);
    }
    if order.buy && cost(order.amount, order.priceCents) > order_limit {
        return Err(Refusal::TooLarge);
    }
    if now >= order.expiry {
        return Err(Refusal::Expired);
    }
    if order.epoch != epoch {
        return Err(Refusal::Cancelled);
    }
    Ok(())
}
