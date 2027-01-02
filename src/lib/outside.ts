/**
 * Asks somebody else's server. It is given up after a moment, and it never follows the answer to another address: some of these
 * requests carry a key of ours, which is for that one host only.
 */
export function askOutside(url: string, init: RequestInit = {}, waitMs = 8_000): Promise<Response> {
  return fetch(url, { signal: AbortSignal.timeout(waitMs), ...init, redirect: 'error' });
}
