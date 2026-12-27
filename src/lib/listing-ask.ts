/**
 * The text a wallet signs to ask for a listing to be opened. Pure and safe for the browser: the page builds it, and the
 * server builds the same text again from its own copy of the listing, so nothing in it can be changed on the way.
 */
export const ASK_VALID_MS = 10 * 60_000;
const CLOCK_SKEW_MS = 60_000;

export function askMessage(listing: { question: string; marketId: string; fingerprint: string }, wallet: string, at: string): string {
  return [
    'Ask Probex to open this market on Arc',
    '',
    'This is free. It is not a transaction, costs no gas and moves nothing.',
    'It does not promise that the market will open.',
    '',
    `Question: ${listing.question}`,
    `Listing: ${listing.marketId}`,
    `Terms: ${listing.fingerprint}`,
    `Wallet: ${wallet}`,
    `Time: ${at}`,
  ].join('\n');
}

/** Why a request signed at `at` is not taken now, or null. */
export function askProblem(at: string, now: Date): string | null {
  const ms = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at) ? Date.parse(at) : Number.NaN;
  if (!Number.isFinite(ms)) return 'The time of the request is not valid';
  if (ms > now.getTime() + CLOCK_SKEW_MS) return 'The clock of this device is ahead. Correct it and ask again';
  return now.getTime() - ms > ASK_VALID_MS ? 'This request is too old. Ask again' : null;
}
