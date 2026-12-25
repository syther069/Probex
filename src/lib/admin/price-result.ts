import { coinGeckoPage, fetchPriceAtClose } from '@/lib/coingecko';
import { arcChain } from '@/lib/contracts';
import { getSql } from '@/lib/db';
import { parseCryptoOracleSpec, type CryptoOracleSpec, type CryptoPriceObservation } from '@/lib/oracle-policy';
import { crossCheckOutcome, type CrossCheckObservation } from '@/lib/price-cross-check';
import { decideCryptoProposal, type ProposalDecision } from '@/lib/v2-settlement-keeper';
import { getCloseObservation, getCrossCheck, recordSettlementAttempt, storeCloseObservation } from '@/lib/v2-settlement-store';
import { fetchSecondPrice, type SecondPrice } from './second-price';

/**
 * The result of a price market, read from its closing price when the owner settles it (until 2026-12-23 a scheduled job
 * watched each close). The rules are the job's own: the first CoinGecko price inside the market's window after close, at or
 * above the target is YES. Coinbase must agree, and with ENABLE_PRICE_CROSS_CHECK the recorded second source too. No usable
 * price means no result. The console shows this same decision beside the market, so the page and the button cannot differ.
 */
export type PriceResult = {
  symbol: string;
  targetPrice: number;
  sourceUrl: string;
  observation: CryptoPriceObservation | null;
  /** Coinbase at close, or null when it could not be read. */
  second: SecondPrice | null;
  /** What the CoinGecko price alone says. The owner may not propose the opposite by hand, even while `decision` is open. */
  stated: 'YES' | 'NO' | null;
  /** The result both sources give, or why there is none. */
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

/** A failed read counts as no second price, and then nothing is decided. */
const readSecond = (spec: CryptoOracleSpec) => fetchSecondPrice(spec.symbol, spec.resolutionTimestamp, spec.maxObservationDelaySeconds).catch((error) => {
  console.error('The second closing price could not be read:', error instanceof Error ? error.message : String(error));
  return null;
});

/** The settlement job's agreement rule (same side of the target, within 1%), with Coinbase as the second source. */
function confirmBySecond(decision: ProposalDecision, spec: CryptoOracleSpec, observation: CryptoPriceObservation, second: SecondPrice | null): ProposalDecision {
  if (!second) return { action: 'manual-review', reason: `CoinGecko gives $${observation.price}, but Coinbase has no price to confirm it. Try again in a minute` };
  // The shared rule names Pyth and Chainlink only. It uses the provider for its text and nothing else.
  const other = { provider: 'coinbase', symbol: spec.symbol, price: second.price, observedAt: second.observedAt } as unknown as CrossCheckObservation;
  const check = crossCheckOutcome(spec, observation, other);
  return check.agree ? decision : { action: 'manual-review', reason: `the two price sources do not agree: ${check.reason}` };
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

/** Null when a price does not decide this market. Reads only. */
export async function priceResult(marketId: string, closeTime: number, nowSec: number): Promise<PriceResult | null> {
  const [row] = await getSql()`select analysis_json from markets_index where market_id = ${marketId} and chain_id = ${arcChain.id}`;
  const analysis = row?.analysis_json as { oracle?: { provider?: unknown; symbol?: unknown; targetPrice?: unknown } } | null | undefined;
  if (analysis?.oracle?.provider !== 'coingecko') return null;
  const undecided = { observation: null, second: null, stated: null };
  let spec: CryptoOracleSpec;
  try {
    spec = parseCryptoOracleSpec(JSON.stringify(analysis), closeTime);
  } catch (error) {
    return {
      symbol: String(analysis.oracle?.symbol ?? ''), targetPrice: Number(analysis.oracle?.targetPrice), sourceUrl: 'https://www.coingecko.com/', ...undecided,
      decision: { action: 'manual-review', reason: `The stored price rule cannot be used: ${error instanceof Error ? error.message : String(error)}` },
    };
  }
  const base = { symbol: spec.symbol, targetPrice: spec.targetPrice, sourceUrl: coinGeckoPage(spec.symbol) };
  if (nowSec < closeTime) return { ...base, ...undecided, decision: decideCryptoProposal(spec, null, nowSec) };
  const [{ observation, missing }, second] = await Promise.all([observe(marketId, spec), readSecond(spec)]);
  if (!observation) return { ...base, ...undecided, second, decision: { action: 'manual-review', reason: missing } };
  const required = process.env.ENABLE_PRICE_CROSS_CHECK === 'true';
  const recorded = required ? await getCrossCheck(marketId).catch(() => null) : null;
  const alone = decideCryptoProposal(spec, observation, nowSec);
  const decision = decideCryptoProposal(spec, observation, nowSec, { required, secondary: recorded });
  return {
    ...base, observation, second, stated: alone.action === 'propose' && alone.questionResult !== 'UNDETERMINED' ? alone.questionResult : null,
    decision: decision.action === 'propose' ? confirmBySecond(decision, spec, observation, second) : decision,
  };
}

/** What the settlement job stored with a proposal: the price at close, and the attempt the site shows as evidence. */
export async function recordPriceProposal(input: { marketId: string; closeTime: number; observation: CryptoPriceObservation; result: 'YES' | 'NO'; txHash: string | null }): Promise<void> {
  const { marketId, closeTime, observation, result, txHash } = input;
  await storeCloseObservation(marketId, closeTime, observation);
  await recordSettlementAttempt({ marketId, status: 'PROPOSED', reason: `Owner console: ${observation.symbol} at $${observation.price}`, txHash, questionResult: result, observation });
}
