import type { CryptoOracleSpec, CryptoPriceObservation } from '@/lib/oracle-policy';

/**
 * Second price source for crypto settlement (rebuild plan Phase 4). The keeper proposes a result only when
 * CoinGecko and this second source agree. Pyth first (Hermes "latest" captured right after close; needs
 * PYTH_API_KEY since the Pyth Core upgrade on 2026-08-26), Chainlink Data Feeds on Arc mainnet as the fallback
 * (no key; no SUI feed; not on Arc testnet). A symbol with no verified feed always goes to manual review.
 */

/** Pyth price feed ids, verified against Hermes /v2/price_feeds on 2026-11-24. */
export const PYTH_FEED_IDS: Record<string, string> = {
  BTC: 'e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43',
  ETH: 'ff61491a931112ddf1bd8147cd1b641375f79f82825126a665490f8e5d6a1ace',
  SOL: 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d',
  XRP: 'ec5d399846a9209f3fe5881d70aae9268c94339ff9817e8d18ff19fa05eea1c8',
  SUI: '23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744',
};

/** Chainlink Data Feed proxies on Arc mainnet (5042), 8 decimals, 24h heartbeat; read live on 2026-11-24. */
export const CHAINLINK_ARC_MAINNET_FEEDS: Record<string, `0x${string}`> = {
  BTC: '0xa109B535C70C8Be9995be64Bb6751AcDB27e03De',
  ETH: '0x50FCDD99D6762D1C170DC6A9111db944AEE6D364',
  SOL: '0x2d04D354f5fDaE3De723df475745B0a9B4edf90C',
  XRP: '0xFFb04Fba8384e0a53Ee9975F9164905030F5ea29',
};

export const CHAINLINK_DECIMALS = 8;
export const CHAINLINK_HEARTBEAT_SECONDS = 86_400;
const CHAINLINK_STALENESS_BUFFER_SECONDS = 600;
export const MAX_SOURCE_DIFFERENCE = 0.01;
export const HERMES_LATEST_URL = 'https://hermes.pyth.network/v2/updates/price/latest';

export type CrossCheckObservation = {
  provider: 'pyth' | 'chainlink';
  symbol: string;
  price: number;
  observedAt: number;
};

type HermesParsed = { parsed?: { id?: string; price?: { price?: string; expo?: number; publish_time?: number } }[] };

/** Pyth price from a Hermes "latest" response, accepted only when published in [close, close + maxDelay]. */
export function parsePythLatest(json: unknown, symbol: string, closeTime: number, maxDelaySeconds: number): CrossCheckObservation | null {
  const id = PYTH_FEED_IDS[symbol.toUpperCase()];
  if (!id) return null;
  const entry = (json as HermesParsed)?.parsed?.find((p) => p?.id?.toLowerCase() === id);
  const raw = entry?.price;
  if (!raw || typeof raw.price !== 'string' || typeof raw.expo !== 'number' || typeof raw.publish_time !== 'number') return null;
  const mantissa = Number(raw.price);
  const price = raw.expo < 0 ? mantissa / 10 ** -raw.expo : mantissa * 10 ** raw.expo;
  if (!Number.isFinite(price) || price <= 0) return null;
  if (raw.publish_time < closeTime || raw.publish_time - closeTime > maxDelaySeconds) return null;
  return { provider: 'pyth', symbol: symbol.toUpperCase(), price, observedAt: raw.publish_time };
}

/** Fetches Pyth's latest price from Hermes. Returns null without PYTH_API_KEY or outside the close window. */
export async function fetchPythAtClose(
  symbol: string,
  closeTime: number,
  maxDelaySeconds: number,
  options: { apiKey?: string; fetchImpl?: typeof fetch } = {},
): Promise<CrossCheckObservation | null> {
  const apiKey = options.apiKey ?? process.env.PYTH_API_KEY?.trim();
  const id = PYTH_FEED_IDS[symbol.toUpperCase()];
  if (!apiKey || !id) return null;
  const doFetch = options.fetchImpl ?? fetch;
  const response = await doFetch(`${HERMES_LATEST_URL}?ids%5B%5D=${id}&parsed=true`, {
    headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`Pyth Hermes ${response.status}`);
  return parsePythLatest(await response.json(), symbol, closeTime, maxDelaySeconds);
}

/**
 * Chainlink round as the price at close (review I4). Read only after close. Accepted when the round was current at
 * close (updated before close, within heartbeat + 10 min) or was updated inside [close, close + maxDelay]. A later
 * round is not the price at close, and a read before close is not either.
 */
export function parseChainlinkRound(
  symbol: string, answer: bigint, updatedAt: number, closeTime: number, maxDelaySeconds: number, now: number,
): CrossCheckObservation | null {
  if (answer <= 0n || now < closeTime) return null;
  if (updatedAt > closeTime + maxDelaySeconds) return null;
  if (closeTime - updatedAt > CHAINLINK_HEARTBEAT_SECONDS + CHAINLINK_STALENESS_BUFFER_SECONDS) return null;
  return { provider: 'chainlink', symbol: symbol.toUpperCase(), price: Number(answer) / 10 ** CHAINLINK_DECIMALS, observedAt: updatedAt };
}

export const CHAINLINK_AGGREGATOR_ABI = [
  {
    type: 'function', name: 'latestRoundData', stateMutability: 'view', inputs: [],
    outputs: [
      { name: 'roundId', type: 'uint80' }, { name: 'answer', type: 'int256' }, { name: 'startedAt', type: 'uint256' },
      { name: 'updatedAt', type: 'uint256' }, { name: 'answeredInRound', type: 'uint80' },
    ],
  },
] as const;

type ReadContract = (args: { address: `0x${string}`; abi: typeof CHAINLINK_AGGREGATOR_ABI; functionName: 'latestRoundData' }) =>
  Promise<readonly [bigint, bigint, bigint, bigint, bigint]>;

/** Reads the Chainlink feed on Arc mainnet as the price at close. Null on other chains (no feeds on testnet) or for SUI. */
export async function readChainlinkOnArc(
  symbol: string, chainId: number, readContract: ReadContract, closeTime: number, maxDelaySeconds: number, now: number,
) {
  const address = CHAINLINK_ARC_MAINNET_FEEDS[symbol.toUpperCase()];
  if (chainId !== 5042 || !address || now < closeTime) return null;
  const [, answer, , updatedAt] = await readContract({ address, abi: CHAINLINK_AGGREGATOR_ABI, functionName: 'latestRoundData' });
  return parseChainlinkRound(symbol, answer, Number(updatedAt), closeTime, maxDelaySeconds, now);
}

export type CrossCheckResult = { agree: true; questionResult: 'YES' | 'NO'; reason: string } | { agree: false; reason: string };

/** Agreement: both prices on the same side of the target (gte) and within 1% of each other. */
export function crossCheckOutcome(
  spec: Pick<CryptoOracleSpec, 'targetPrice' | 'symbol'>,
  primary: CryptoPriceObservation,
  secondary: CrossCheckObservation | null | undefined,
): CrossCheckResult {
  if (!secondary) return { agree: false, reason: `no second price source for ${spec.symbol} at close` };
  if (secondary.symbol.toUpperCase() !== spec.symbol.toUpperCase()) {
    return { agree: false, reason: `the second source is for ${secondary.symbol}, not ${spec.symbol}` };
  }
  const primaryYes = primary.price >= spec.targetPrice;
  const secondaryYes = secondary.price >= spec.targetPrice;
  if (primaryYes !== secondaryYes) {
    return { agree: false, reason: `${primary.provider} ${primary.price} and ${secondary.provider} ${secondary.price} fall on different sides of ${spec.targetPrice}` };
  }
  const difference = Math.abs(primary.price - secondary.price) / primary.price;
  if (difference > MAX_SOURCE_DIFFERENCE) {
    return { agree: false, reason: `${primary.provider} and ${secondary.provider} differ by ${(difference * 100).toFixed(2)}% (max 1%)` };
  }
  return {
    agree: true,
    questionResult: primaryYes ? 'YES' : 'NO',
    reason: `${primary.provider} ${primary.price} and ${secondary.provider} ${secondary.price} agree (${(difference * 100).toFixed(2)}% apart)`,
  };
}
