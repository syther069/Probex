/**
 * The least a trade may spend: exactly 1 USDC, on every network and in every trade window. This is the only place it is
 * set. The contracts have no minimum, and no preset, limit or pool rule may ask for more.
 */
export const MIN_TRADE_USDC = 1_000_000n;
export const MIN_TRADE_TEXT = 'The minimum is 1 USDC.';
