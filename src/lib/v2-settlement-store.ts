import { getSql } from '@/lib/db';
import type { CryptoPriceObservation } from '@/lib/oracle-policy';
import type { CrossCheckObservation } from '@/lib/price-cross-check';

export type V2SettlementMarket = {
  marketId: string;
  marketAddress: `0x${string}`;
  closeTime: number;
  oracleState: string;
  category: string;
  analysisJson: string;
};

/** Open or awaiting-result V2 markets on this chain, joined with their indexed terms. */
export async function getV2SettlementMarkets(chainId: number): Promise<V2SettlementMarket[]> {
  const rows = await getSql()`
    select v.market_id, v.market_address, v.close_time, v.oracle_state, m.category, m.analysis_json
    from markets_v2 v join markets_index m on m.market_id = v.market_id
    where v.chain_id = ${chainId} and v.market_state in ('OPEN', 'CLOSED')
      and v.oracle_state in ('NONE', 'REQUESTED')
      and (
        (v.close_time > extract(epoch from now()) - 6 * 3600 and v.close_time < extract(epoch from now()) + 600)
        -- Mirrored venue markets wait for the venue, which can settle days after close (or close early).
        -- Only venue sources count as mirrored (review M9): other rows may carry a 'source' too.
        or (v.oracle_state = 'REQUESTED' and ((m.analysis_json ->> 'source') in ('polymarket', 'kalshi', 'manifold')
          or (m.analysis_json -> 'oracle' ->> 'provider') in ('polymarket', 'kalshi', 'manifold')))
      )
    order by v.close_time asc limit 60
  `;
  return rows.map((r) => ({
    marketId: String(r.market_id), marketAddress: String(r.market_address) as `0x${string}`, closeTime: Number(r.close_time),
    oracleState: String(r.oracle_state), category: String(r.category).toUpperCase(), analysisJson: JSON.stringify(r.analysis_json ?? {}),
  }));
}

export async function getCloseObservation(marketId: string): Promise<CryptoPriceObservation | null> {
  const [r] = await getSql()`select symbol, price, observed_at, provider from close_observations where market_id = ${marketId}`;
  return r ? { provider: r.provider as 'coingecko', symbol: String(r.symbol), price: Number(r.price), observedAt: Number(r.observed_at) } : null;
}

/** First valid observation wins; later attempts never overwrite it. */
export async function storeCloseObservation(marketId: string, closeTime: number, o: CryptoPriceObservation): Promise<boolean> {
  const rows = await getSql()`
    insert into close_observations (market_id, symbol, price, observed_at, provider, close_time)
    values (${marketId}, ${o.symbol.toUpperCase()}, ${o.price}, ${o.observedAt}, ${o.provider}, ${closeTime})
    on conflict (market_id) do nothing returning market_id`;
  return rows.length > 0;
}

export async function recordSettlementAttempt(input: {
  marketId: string; status: 'PROPOSED' | 'SKIPPED' | 'MANUAL_REVIEW' | 'FAILED';
  reason: string; txHash?: string | null; questionResult?: 'YES' | 'NO' | null; observation?: CryptoPriceObservation | null;
}) {
  await getSql()`
    insert into oracle_attempts (market_id, status, transaction_hash, error_message, provider, observed_value, observed_at, decision_reason, question_result)
    values (${input.marketId}, ${`V2_${input.status}`}, ${input.txHash ?? null}, ${input.status === 'FAILED' ? input.reason.slice(0, 500) : null},
      ${input.observation?.provider ?? null}, ${input.observation ? String(input.observation.price) : null},
      ${input.observation ? new Date(input.observation.observedAt * 1000).toISOString() : null}, ${input.reason.slice(0, 500)}, ${input.questionResult ?? null})`;
}

/** Second price source at close (Pyth preferred, else Chainlink on Arc). Needs migration 013. */
export async function getCrossCheck(marketId: string): Promise<CrossCheckObservation | null> {
  const [r] = await getSql()`select provider, symbol, price, observed_at from close_cross_checks
    where market_id = ${marketId} order by (provider = 'pyth') desc limit 1`;
  return r ? { provider: r.provider as CrossCheckObservation['provider'], symbol: String(r.symbol), price: Number(r.price), observedAt: Number(r.observed_at) } : null;
}

/** First valid row per provider wins; later attempts never overwrite it. */
export async function storeCrossCheck(marketId: string, closeTime: number, o: CrossCheckObservation): Promise<boolean> {
  const rows = await getSql()`
    insert into close_cross_checks (market_id, provider, symbol, price, observed_at, close_time)
    values (${marketId}, ${o.provider}, ${o.symbol.toUpperCase()}, ${o.price}, ${o.observedAt}, ${closeTime})
    on conflict (market_id, provider) do nothing returning market_id`;
  return rows.length > 0;
}

/** The venue result recorded by settle-external-markets for a mirrored Arc market, or null. */
export async function getExternalSettlementState(chainId: number, marketId: string) {
  const [r] = await getSql()`select status, source_outcome, source_outcome_observed_at from external_market_settlements
    where chain_id = ${chainId} and lower(arc_market_id) = lower(${marketId}) limit 1`;
  if (!r) return null;
  const seen = r.source_outcome_observed_at ? Math.floor(new Date(r.source_outcome_observed_at as string).getTime() / 1000) : NaN;
  return {
    status: String(r.status),
    sourceOutcome: (r.source_outcome ?? null) as 'YES' | 'NO' | 'UNDETERMINED' | null,
    observedAt: Number.isFinite(seen) ? seen : null,
  };
}
