/**
 * A market's terms as the chain holds them (mainnet plan 6.3). The market stores the text of its terms (ancillaryData) and
 * a hash that also covers its price rule (resolutionSourceHash). Settlement rebuilds the price rule from that text and uses
 * it only when it gives the same hash, so it trusts neither our database nor our website.
 */
import { hexToString, keccak256, toBytes, type Hash, type Hex } from 'viem';
import { ORACLE_POLICY_VERSION, type CryptoOracleSpec } from '@/lib/oracle-policy';

/** One canonical JSON for every commitment, so a hash can be checked again later. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export const commitmentHash = (value: unknown): Hash => keccak256(toBytes(stableJson(value)));

/** The price at close may be taken up to this long after close (same as the market job). */
const PRICE_OBSERVATION_DELAY_SECONDS = 300;

/** The price rule of an X Intent price market: CoinGecko, at or above, at close. */
export function priceSpec(symbol: string, targetPrice: number, closeTime: number): CryptoOracleSpec {
  return {
    version: ORACLE_POLICY_VERSION, settlementModel: 'ai-agreement-v1', provider: 'coingecko', symbol, targetPrice, comparator: 'gte',
    resolutionTimestamp: closeTime, maxObservationDelaySeconds: PRICE_OBSERVATION_DELAY_SECONDS,
  };
}

export type ChainTerms =
  | { kind: 'price'; question: string; spec: CryptoOracleSpec }
  | { kind: 'event'; question: string }
  | { kind: 'unknown'; question: string | null; reason: string };

/** `symbols`: the assets a price market may use (the ones with a Chainlink feed). Never throws. */
export function termsFromChain(market: { ancillaryData: Hex; resolutionSourceHash: Hash; closeTime: number }, symbols: readonly string[]): ChainTerms {
  let text: { question?: unknown; category?: unknown; resolutionCriteria?: unknown };
  try { text = JSON.parse(hexToString(market.ancillaryData)) ?? {}; } catch { return { kind: 'unknown', question: null, reason: 'the terms on chain are not readable' }; }
  const question = typeof text.question === 'string' ? text.question : null;
  const { category, resolutionCriteria } = text;
  if (question === null || typeof category !== 'string' || typeof resolutionCriteria !== 'string') return { kind: 'unknown', question, reason: 'the terms on chain are incomplete' };
  const matches = (oracle: unknown) => commitmentHash({ category, resolutionCriteria, oracle }) === market.resolutionSourceHash.toLowerCase();
  if (matches(null)) return { kind: 'event', question };
  const numbers = new Set([...resolutionCriteria.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map(([n]) => Number(n.replace(/,/g, ''))).filter((n) => n > 0));
  for (const symbol of symbols) for (const target of numbers) {
    const spec = priceSpec(symbol, target, market.closeTime);
    if (matches(spec)) return { kind: 'price', question, spec };
  }
  return { kind: 'unknown', question, reason: 'the price rule does not match the hash on chain' };
}
