/** USDC (6-decimal ERC-20 view) kept in the account so it can always pay its own network fee. */
export const GAS_RESERVE_USDC = 50_000n;

/** The part of a balance a buy or withdraw may use. Never negative. */
export const spendable = (balance: bigint): bigint => (balance > GAS_RESERVE_USDC ? balance - GAS_RESERVE_USDC : 0n);

export const canAfford = (balance: bigint, amount: bigint): boolean => amount <= spendable(balance);
