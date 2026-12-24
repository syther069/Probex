import { coinGeckoPage, fetchPriceAtClose } from '@/lib/coingecko';
import { arcChain } from '@/lib/contracts';
import { getSql } from '@/lib/db';
import { parseCryptoOracleSpec, type CryptoOracleSpec, type CryptoPriceObservation } from '@/lib/oracle-policy';
import { decideCryptoProposal, type ProposalDecision } from '@/lib/v2-settlement-keeper';
import { getCloseObservation, getCrossCheck, recordSettlementAttempt, storeCloseObservation } from '@/lib/v2-settlement-store';

/**
 * The result of a price market, read from its closing price when the owner settles it (until 2026-12-23 a scheduled job
 * watched each close). The rules are the job's own: the first CoinGecko price inside the market's window after close, at or
 * above the target is YES, and with ENABLE_PRICE_CROSS_CHECK a second source must agree. No usable price means no result.
 */
export type PriceResult = {
  symbol: string;
  targetPrice: number;
  sourceUrl: string;
  observation: CryptoPriceObservation | null;
  decision: ProposalDecision;
};

/** A price recorded at close wins; otherwise CoinGecko's history. The reason says why there is none. */
async function observe(marketId: string, spec: CryptoOracleSpec): Promise<{ observation: CryptoPriceObservation | null; missing: string }> {
  const recorded = await getCloseObservation(marketId).catch(() => null);
  if (recorded) return { observation: recorded, missing: '' };
  try {
    const found = await fetchPriceAtClose(spec.symbol, spec.resolutionTimestamp, spec.maxObservationDelaySeconds);
    if (found) return { observation: { provider: 'coingecko', symbol: spec.symbol, ...found }, missing: '' };
    return { observation: null, missing: `CoinGecko has no ${spec.symbol} price within ${spec.maxObservationDelaySeconds} seconds after close. Right after close, try again in a few minutes` };
  } catch (error) {
    console.error('Closing price could not be read:', error instanceof Error ? error.message : String(error));
    return { observation: null, missing: 'CoinGecko could not be read. Try again in a minute' };
  }
}

/**
 * V3: the closing price, saved the first time it is found. CoinGecko keeps its five-minute prices for a day only, and the
 * first Chainlink price after close can come that late, so the owner may need this one the next day.
 */
export async function keepClosingPrice(marketId: string, spec: CryptoOracleSpec) {
  const found = await observe(marketId, spec);
  if (found.observation) await storeCloseObservation(marketId, spec.resolutionTimestamp, found.observation);
  return found;
}

/** Null when a price does not decide this market. */
export async function priceResult(marketId: string, closeTime: number, nowSec: number): Promise<PriceResult | null> {
  const [row] = await getSql()`select analysis_json from markets_index where market_id = ${marketId} and chain_id = ${arcChain.id}`;
  const analysis = row?.analysis_json as { oracle?: { provider?: unknown; symbol?: unknown; targetPrice?: unknown } } | null | undefined;
  if (analysis?.oracle?.provider !== 'coingecko') return null;
  const manual = (reason: string): PriceResult => ({
    symbol: String(analysis.oracle?.symbol ?? ''), targetPrice: Number(analysis.oracle?.targetPrice), sourceUrl: 'https://www.coingecko.com/',
    observation: null, decision: { action: 'manual-review', reason },
  });
  let spec: CryptoOracleSpec;
  try {
    spec = parseCryptoOracleSpec(JSON.stringify(analysis), closeTime);
  } catch (error) {
    return manual(`The stored price rule cannot be used: ${error instanceof Error ? error.message : String(error)}`);
  }
  const base = { symbol: spec.symbol, targetPrice: spec.targetPrice, sourceUrl: coinGeckoPage(spec.symbol) };
  if (nowSec < closeTime) return { ...base, observation: null, decision: decideCryptoProposal(spec, null, nowSec) };
  const { observation, missing } = await observe(marketId, spec);
  if (!observation) return { ...base, observation, decision: { action: 'manual-review', reason: missing } };
  const required = process.env.ENABLE_PRICE_CROSS_CHECK === 'true';
  const secondary = required ? await getCrossCheck(marketId).catch(() => null) : null;
  return { ...base, observation, decision: decideCryptoProposal(spec, observation, nowSec, { required, secondary }) };
}

/** What the settlement job stored with a proposal: the price at close, and the attempt the site shows as evidence. */
export async function recordPriceProposal(input: { marketId: string; closeTime: number; observation: CryptoPriceObservation; result: 'YES' | 'NO'; txHash: string | null }): Promise<void> {
  const { marketId, closeTime, observation, result, txHash } = input;
  await storeCloseObservation(marketId, closeTime, observation);
  await recordSettlementAttempt({ marketId, status: 'PROPOSED', reason: `Owner console: ${observation.symbol} at $${observation.price}`, txHash, questionResult: result, observation });
}
