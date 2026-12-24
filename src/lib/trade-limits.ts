/**
 * The least a trade may spend: exactly 1 USDC, on every network and in every trade window. This is the only place it is
 * set. The contracts have no minimum, and no preset, limit or pool rule may ask for more.
 */
export const MIN_TRADE_USDC = 1_000_000n;
export const MIN_TRADE_TEXT = 'The minimum is 1 USDC.';

/**
 * Launch limits for V3 markets (owner, 2026-12-23): 100 USDC per trade, and 500 USDC of buys per wallet in 24 hours. The
 * site never sends a buy above them. They are the site's own rules: the contracts hold only the caps per market and for
 * all markets together, which also apply to someone who calls the contracts directly. Selling and claiming have no limit.
 */
export const MAX_TRADE_USDC = 100_000_000n;
export const MAX_DAY_USDC = 500_000_000n;

/** What /api/trade-check says about one wallet. */
export type BuyCheck = {
  /** The owner has closed new buys for the visitor's country. */
  blocked: boolean;
  /** USDC this wallet spent on buys in the last 24 hours. */
  spent: bigint;
};

/** Why this buy is not allowed, or null. `check` is null while the wallet has not been checked: then only the amount counts. */
export function buyProblem(amount: bigint, check: BuyCheck | null): string | null {
  if (check?.blocked) return 'New trades are not available in your country. You can still sell and claim.';
  if (amount < MIN_TRADE_USDC) return MIN_TRADE_TEXT;
  if (amount > MAX_TRADE_USDC) return `You can buy for up to ${MAX_TRADE_USDC / 1_000_000n} USDC at a time.`;
  if (!check || check.spent + amount <= MAX_DAY_USDC) return null;
  const day = `${MAX_DAY_USDC / 1_000_000n} USDC`;
  const left = MAX_DAY_USDC - check.spent;
  if (left < MIN_TRADE_USDC) return `This wallet has reached ${day} of buys in 24 hours. Try again later. You can still sell and claim.`;
  // Rounded down, so the amount named here always goes through.
  return `A wallet can buy for up to ${day} in 24 hours. This one can still buy for ${Number(left / 10_000n) / 100} USDC.`;
}
