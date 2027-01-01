/** What a visitor reads for each code of the exchange. An unknown code gets a general sentence, never the code itself. */
const MESSAGES: Record<string, string> = {
  not_enough_usdc: 'Your wallet does not have enough USDC for this order and the ones that already wait.',
  not_enough_approval: 'The USDC permission is too low for this order. Try again, and approve the amount your wallet shows.',
  not_enough_tokens: 'You do not hold enough tokens for this sale. A sale that waits already counts.',
  too_small: 'The smallest buy is 0.10 USDC.',
  too_large: 'This order is above the limit for one order. Choose a smaller amount.',
  day_limit: 'This wallet has reached the limit for buys in 24 hours. Selling still works.',
  too_many_orders: 'You have too many waiting orders. Cancel one first.',
  trading_ended: 'Trading on this market has ended.',
  paused: 'Trading on this market is paused. You keep what you hold.',
  bad_signature: 'The signature does not fit this order. Check that the right wallet is connected and try again.',
  cancelled: 'All earlier orders of this wallet were cancelled. Try again.',
  expired: 'This order has already ended. Try again.',
  filled: 'This order was already filled.',
  unknown_market: 'The exchange does not know this market.',
  not_found: 'The exchange does not know this order or market.',
  not_invited: 'The exchange does not take orders from this wallet right now. No order was placed.',
  country_blocked: 'New trades are not available in your country. You can still sell and cancel.',
  too_many_requests: 'Too many requests. Wait a minute and try again.',
  busy: 'Many orders arrived at once. Try again in a moment.',
  arc_unavailable: 'Arc does not answer right now. Try again in a moment.',
};
export const UNAVAILABLE = 'The exchange does not answer right now. Try again in a moment.';
const BAD = 'The exchange did not accept this order. Nothing was placed.';

export const exchangeMessage = (code: string): string =>
  (Object.hasOwn(MESSAGES, code) ? MESSAGES[code] : /unavailable|store/.test(code) ? UNAVAILABLE : BAD);

const CLOSED: Record<string, string> = {
  cancelled: 'Cancelled',
  expired: 'Ended without a match',
  not_enough_usdc: 'Closed: the wallet no longer had the USDC',
  not_enough_tokens: 'Closed: the wallet no longer had the tokens',
  skipped: 'Closed: it could not be matched',
};
export const closedText = (reason: string | null): string => (reason && Object.hasOwn(CLOSED, reason) ? CLOSED[reason] : 'Closed');
