/**
 * The second source for a closing price: Coinbase, in US dollars, from its public one-minute candles. They need no key and
 * stay readable for years, so a result can be checked hours after close. CoinGecko stays the source the market names; this
 * one can only stop a result, never make one.
 */
export type SecondPrice = { price: number; observedAt: number; sourceUrl: string };

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

/** The opening price of the first candle at or after `closeTime`, at most `maxDelaySeconds` later. Null when there is none. */
export async function fetchSecondPrice(symbol: string, closeTime: number, maxDelaySeconds: number): Promise<SecondPrice | null> {
  const coin = symbol.toUpperCase();
  if (!/^[A-Z0-9]{2,10}$/.test(coin)) throw new Error('Not a coin symbol');
  const query = new URLSearchParams({ granularity: '60', start: iso(closeTime), end: iso(closeTime + maxDelaySeconds) });
  const response = await fetch(`https://api.exchange.coinbase.com/products/${coin}-USD/candles?${query}`, { cache: 'no-store', signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error(`Coinbase candle request failed with status ${response.status}`);
  const candles = await response.json() as unknown;
  if (!Array.isArray(candles)) throw new Error('Invalid Coinbase candle response format');
  // Each candle is [time, low, high, open, close, volume], newest first.
  const [first] = candles
    .filter((c): c is number[] => Array.isArray(c) && Number.isSafeInteger(c[0]) && Number.isFinite(c[3]) && c[3] > 0 && c[0] >= closeTime && c[0] <= closeTime + maxDelaySeconds)
    .sort((a, b) => a[0] - b[0]);
  return first ? { price: first[3], observedAt: first[0], sourceUrl: `https://exchange.coinbase.com/trade/${coin}-USD` } : null;
}
