import { askOutside } from '@/lib/outside';

export interface CryptoData {
  id: string;
  symbol: string;
  current_price: number;
  price_change_percentage_24h: number;
  market_cap: number;
  market_cap_rank: number;
  total_volume: number;
  high_24h: number;
  low_24h: number;
  price_source: 'coingecko' | 'binance';
  price_observed_at: number;
}

export interface TickerPrice {
  symbol: string;
  price: number;
  change: number;
}

export interface FreshCryptoPrice {
  id: string;
  symbol: string;
  current_price: number;
  price_source: 'coingecko';
  price_observed_at: number;
}

const BASE_URL = 'https://api.coingecko.com/api/v3';
const CACHE_TTL_MS = 60_000;
const MARKETS = [
  { id: 'bitcoin', symbol: 'btc' },
  { id: 'ethereum', symbol: 'eth' },
  { id: 'solana', symbol: 'sol' },
  { id: 'sui', symbol: 'sui' },
  { id: 'ripple', symbol: 'xrp' },
  { id: 'avalanche-2', symbol: 'avax' },
] as const;
/** Extra coins for X-trend markets, only with TREND_EXTRA_SYMBOLS=true (oracle-policy allows them under the same flag). */
const EXTRA_MARKETS = [
  { id: 'dogecoin', symbol: 'doge' },
  { id: 'binancecoin', symbol: 'bnb' },
  { id: 'chainlink', symbol: 'link' },
  { id: 'the-open-network', symbol: 'ton' },
] as const;
const ACTIVE_MARKETS = process.env.TREND_EXTRA_SYMBOLS === 'true' ? [...MARKETS, ...EXTRA_MARKETS] : MARKETS;
const MARKET_IDS = ACTIVE_MARKETS.map(({ id }) => id).join(',');

let cachedAt = 0;
let cachedCryptoData: CryptoData[] | null = null;

function getHeaders(): HeadersInit {
  const apiKey = process.env.COINGECKO_API_KEY;
  return apiKey ? { 'x-cg-demo-api-key': apiKey } : {};
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

export function assertCryptoData(value: unknown): CryptoData[] {
  if (!Array.isArray(value)) {
    throw new Error('Invalid CoinGecko response format');
  }

  return value.map((item) => {
    const data = item as Partial<CryptoData>;
    if (
      typeof data.id !== 'string' ||
      data.id.trim().length === 0 ||
      typeof data.symbol !== 'string' ||
      data.symbol.trim().length === 0 ||
      !isPositiveFiniteNumber(data.current_price) ||
      !isFiniteNumber(data.price_change_percentage_24h) ||
      !isNonNegativeFiniteNumber(data.market_cap) ||
      !Number.isInteger(data.market_cap_rank) ||
      !isPositiveFiniteNumber(data.market_cap_rank) ||
      !isNonNegativeFiniteNumber(data.total_volume) ||
      !isPositiveFiniteNumber(data.high_24h) ||
      !isPositiveFiniteNumber(data.low_24h) ||
      data.high_24h < data.low_24h ||
      (data.price_source !== 'coingecko' && data.price_source !== 'binance') ||
      !Number.isInteger(data.price_observed_at) ||
      !isPositiveFiniteNumber(data.price_observed_at)
    ) {
      throw new Error('CoinGecko returned incomplete market data');
    }

    return {
      id: data.id,
      symbol: data.symbol,
      current_price: data.current_price,
      price_change_percentage_24h: data.price_change_percentage_24h,
      market_cap: data.market_cap,
      market_cap_rank: data.market_cap_rank,
      total_volume: data.total_volume,
      // The live price and the 24h range can come from different snapshots or
      // providers. A 24h range must contain the current price, so widen it
      // rather than hand the AI an impossible "low above price" context.
      high_24h: Math.max(data.high_24h, data.current_price),
      low_24h: Math.min(data.low_24h, data.current_price),
      price_source: data.price_source,
      price_observed_at: data.price_observed_at,
    };
  });
}

async function fetchBinanceFallback(): Promise<CryptoData[]> {
  const symbols = [
    { id: 'bitcoin', symbol: 'btc', pair: 'BTCUSDT' },
    { id: 'ethereum', symbol: 'eth', pair: 'ETHUSDT' },
    { id: 'solana', symbol: 'sol', pair: 'SOLUSDT' },
    { id: 'ripple', symbol: 'xrp', pair: 'XRPUSDT' },
    { id: 'sui', symbol: 'sui', pair: 'SUIUSDT' },
    { id: 'avalanche-2', symbol: 'avax', pair: 'AVAXUSDT' },
  ];

  const pairsParam = JSON.stringify(symbols.map((s) => s.pair));
  const res = await askOutside(`https://api.binance.com/api/v3/ticker/24hr?symbols=${encodeURIComponent(pairsParam)}`, {
    next: { revalidate: 60 },
  });

  if (!res.ok) {
    throw new Error(`Binance fallback failed with status ${res.status}`);
  }

  const data = (await res.json()) as Array<{
    symbol: string;
    lastPrice: string;
    priceChangePercent: string;
    quoteVolume: string;
    highPrice: string;
    lowPrice: string;
    closeTime: number;
  }>;

  if (!Array.isArray(data)) {
    throw new Error('Invalid Binance ticker response');
  }

  const tickerMap = new Map(data.map((t) => [t.symbol, t]));

  return assertCryptoData(symbols.map((s, idx) => {
    const t = tickerMap.get(s.pair);
    if (!t) throw new Error(`Missing ticker data for ${s.pair}`);
    return {
      id: s.id,
      symbol: s.symbol,
      current_price: parseFloat(t.lastPrice),
      price_change_percentage_24h: parseFloat(t.priceChangePercent),
      market_cap: 0,
      market_cap_rank: idx + 1,
      total_volume: parseFloat(t.quoteVolume),
      high_24h: parseFloat(t.highPrice),
      low_24h: parseFloat(t.lowPrice),
      price_source: 'binance' as const,
      price_observed_at: Math.floor(t.closeTime / 1000),
    };
  }));
}

export async function fetchCryptoMarkets(): Promise<CryptoData[]> {
  const now = Date.now();
  if (cachedCryptoData && now - cachedAt < CACHE_TTL_MS) {
    return cachedCryptoData;
  }

  try {
    const url = `${BASE_URL}/coins/markets?vs_currency=usd&ids=${MARKET_IDS}`;
    const response = await askOutside(url, {
      headers: getHeaders(),
      next: { revalidate: 60 },
    });

    if (response.ok) {
      const raw = await response.json();
      if (!Array.isArray(raw)) {
        throw new Error('Invalid CoinGecko response format');
      }
      const data = assertCryptoData(raw.map((item) => {
        const value = item as Record<string, unknown>;
        const observedAt = typeof value.last_updated === 'string'
          ? Math.floor(Date.parse(value.last_updated) / 1000)
          : Number.NaN;
        return {
          ...value,
          price_source: 'coingecko',
          price_observed_at: observedAt,
        };
      }));
      cachedCryptoData = data;
      cachedAt = Date.now();
      return data;
    }
  } catch (cgError) {
    console.warn('CoinGecko fetch failed; attempting Binance fallback:', cgError);
  }

  // Secondary fallback provider: Binance public ticker
  const fallbackData = await fetchBinanceFallback();
  cachedCryptoData = fallbackData;
  cachedAt = Date.now();
  return fallbackData;
}

export async function fetchFreshCryptoPrices(): Promise<FreshCryptoPrice[]> {
  const url = `${BASE_URL}/simple/price?ids=${MARKET_IDS}&vs_currencies=usd&include_last_updated_at=true&precision=full`;
  const response = await askOutside(url, { headers: getHeaders(), cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`CoinGecko current-price request failed with status ${response.status}`);
  }

  const raw = await response.json();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Invalid CoinGecko current-price response format');
  }

  const data = raw as Record<string, unknown>;
  const prices: FreshCryptoPrice[] = [];
  for (const market of ACTIVE_MARKETS) {
    const value = data[market.id];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    if (
      !isPositiveFiniteNumber(record.usd) ||
      !Number.isSafeInteger(record.last_updated_at) ||
      !isPositiveFiniteNumber(record.last_updated_at)
    ) {
      continue;
    }

    prices.push({
      id: market.id,
      symbol: market.symbol,
      current_price: record.usd,
      price_source: 'coingecko',
      price_observed_at: record.last_updated_at,
    });
  }

  if (prices.length === 0) {
    throw new Error('CoinGecko returned no valid current-price observations');
  }
  return prices;
}

export async function fetchTickerPrices(): Promise<TickerPrice[]> {
  const markets = await fetchCryptoMarkets();
  return markets.map((market) => ({
    symbol: market.symbol.toUpperCase(),
    price: market.current_price,
    change: market.price_change_percentage_24h,
  }));
}

const coinId = (symbol: string): string => {
  const market = ACTIVE_MARKETS.find((m) => m.symbol === symbol.toLowerCase());
  if (!market) throw new Error(`No CoinGecko coin for ${symbol}`);
  return market.id;
};
export const coinGeckoPage = (symbol: string) => `https://www.coingecko.com/en/coins/${coinId(symbol)}`;

/**
 * The first USD price at or after `closeTime`, at most `maxDelaySeconds` later, from CoinGecko's price history, so a
 * result can be read hours after close. Null when the history has no price in that window; never the nearest one.
 * CoinGecko keeps five-minute prices for one day and hourly ones after that.
 */
export async function fetchPriceAtClose(symbol: string, closeTime: number, maxDelaySeconds: number): Promise<{ price: number; observedAt: number } | null> {
  const url = `${BASE_URL}/coins/${coinId(symbol)}/market_chart/range?vs_currency=usd&from=${closeTime}&to=${closeTime + maxDelaySeconds}&precision=full`;
  const response = await askOutside(url, { headers: getHeaders(), cache: 'no-store' });
  if (!response.ok) throw new Error(`CoinGecko price-history request failed with status ${response.status}`);
  const { prices } = await response.json() as { prices?: unknown };
  if (!Array.isArray(prices)) throw new Error('Invalid CoinGecko price-history response format');
  const inWindow = prices
    .filter((p): p is [number, number] => Array.isArray(p) && isFiniteNumber(p[0]) && isPositiveFiniteNumber(p[1])
      && p[0] >= closeTime * 1000 && p[0] <= (closeTime + maxDelaySeconds) * 1000)
    .sort((a, b) => a[0] - b[0]);
  return inWindow.length ? { price: inWindow[0][1], observedAt: Math.floor(inWindow[0][0] / 1000) } : null;
}
