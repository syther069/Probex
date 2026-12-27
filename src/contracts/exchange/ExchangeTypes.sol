// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

/// @notice The fixed terms of a market. Its id is the EIP-712 struct hash of these fields, so nothing in it can change.
struct Market {
    bytes32 termsHash; // the question, the rules and the source, as published
    uint64 tradingEnds; // no match from this moment on
    uint64 closeTime; // a result can be proposed from this moment on
    uint64 cancelTime; // without a result by then, anyone can cancel: every token pays 0.50
    uint64 disputeWindow; // seconds a proposed result can be disputed
    uint128 bond; // USDC a dispute costs
    uint16 feeBps; // paid by the newer order of a match, on the USDC it pays or gets
}

/// @notice What a user signs. It can be filled in parts, never beyond `amount`, never at a worse price than `priceCents`.
struct Order {
    address wallet;
    bytes32 marketId;
    bool buy; // false: sell
    bool yes; // false: NO
    uint8 priceCents; // 1 to 99, the most a buyer pays or the least a seller gets for one token
    uint128 amount; // token units (6 decimals), in steps of 0.01 token
    uint16 maxFeeBps;
    uint64 expiry; // no match from this moment on
    uint64 epoch; // must equal the wallet's epoch: cancelAllOrders() raises it
    uint256 salt; // makes two equal orders different
}

enum Status {
    NONE, // never matched, so nothing is stored
    OPEN,
    PROPOSED,
    DISPUTED,
    FINAL
}

enum Outcome {
    NONE,
    YES,
    NO,
    CANCELLED // every token pays 0.50 USDC
}

/// @notice Why an order cannot be filled.
enum Refusal {
    NONE,
    WRONG_MARKET,
    BAD_AMOUNT,
    BAD_PRICE,
    TOO_LARGE,
    EXPIRED,
    CANCELLED,
    FILLED,
    FEE_TOO_HIGH,
    SAME_WALLET,
    NO_CROSS,
    LIMIT,
    NO_TOKENS,
    BAD_SIGNATURE,
    NO_USDC
}
