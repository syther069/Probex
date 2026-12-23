import type { Market, MarketCategory, MarketOutcome, MarketStatus, SerializableMarket } from './types';
import type { V2MarketRecord } from './v2-repository';
import type { MarketScope } from './market-scope';
import { aiPicksYes } from './market-insight';
import { followSideOf, isMirroredVenueAnalysis, type AnalysisLike } from './market-display';
import { getExternalSettlementsByArcMarketIds } from './markets/externalSettlement';
import { eventForecastsEnabled } from '@/lib/signal-intelligence/flags';
import { getEventForecastSummaries } from '@/lib/signal-intelligence/event-forecast-store';
import type { ForecastSummary } from '@/lib/signal-intelligence/forecast-summary';

const CATEGORY_BY_ID: Record<number, MarketCategory> = {
  1: 'CRYPTO',
  2: 'SPORTS',
  3: 'POLITICS',
  4: 'TECHNOLOGY',
  5: 'ECONOMICS',
  6: 'CULTURE',
};

function statusFromV2(state: string): MarketStatus {
  if (state === 'RESOLVED') return 'RESOLVED';
  if (state === 'VOIDED') return 'VOIDED';
  if (state === 'CLOSED') return 'PENDING_RESOLUTION';
  return 'OPEN';
}

/**
 * Maps the on-chain YES/NO result to the product's FOLLOW/FADE label.
 * FOLLOW means the AI's pick won, so when the AI picked NO a YES result is FADE.
 */
export function outcomeFromV2(outcome: string | null, aiPrediction?: string | null): MarketOutcome {
  const aiIsYes = aiPicksYes(aiPrediction);
  if (outcome === 'YES') return aiIsYes ? 'FOLLOW' : 'FADE';
  if (outcome === 'NO') return aiIsYes ? 'FADE' : 'FOLLOW';
  if (outcome === 'UNDETERMINED') return 'CANCELLED';
  return 'PENDING';
}

function parseAnalysis(value: unknown): Market['analysis'] {
  if (!value) return undefined;
  if (typeof value === 'object') return value as Market['analysis'];
  try {
    return JSON.parse(String(value)) as Market['analysis'];
  } catch {
    return undefined;
  }
}

async function getV2DisplayRows(marketIds: string[], scope: MarketScope) {
  if (marketIds.length === 0) return new Map<string, { question?: string; analysis?: Market['analysis']; category?: string }>();
  const rows = await scope.sql()`
    select market_id, question, analysis_json, category from markets_index
    where market_id = any(${marketIds}) and chain_id = ${scope.chainId}
  `;
  return new Map(rows.map((row) => [
    String(row.market_id),
    {
      question: row.question ? String(row.question) : undefined,
      analysis: parseAnalysis(row.analysis_json),
      category: row.category ? String(row.category) : undefined,
    },
  ]));
}

/**
 * ENABLE_EVENT_FORECASTS: gives a market its stored AI forecast (median probability, pick, confidence, agreement).
 * Mirrored venue markets keep their venue price and get no ArcSignal forecast. The pick is also the follow side, so
 * the outcome label is computed from this same analysis.
 */
export function withEventForecast(analysis: Market['analysis'], summary: ForecastSummary | undefined): Market['analysis'] {
  if (!summary || isMirroredVenueAnalysis(analysis as AnalysisLike)) return analysis;
  return {
    summary: '', bullCase: '', bearCase: '', keyFactors: [], sources: [], generatedAt: new Date().toISOString(),
    ...analysis,
    prediction: summary.prediction, probability: summary.probability, confidence: summary.confidence, agreement: summary.agreement,
  };
}

export async function toSerializableV2Markets(records: V2MarketRecord[], scope: MarketScope): Promise<SerializableMarket[]> {
  const recordIds = records.map((record) => record.marketId);
  const [displayRows, externalSettlements, forecasts] = await Promise.all([
    getV2DisplayRows(recordIds, scope),
    // V3 has no mirrored venue markets, so there is nothing to look up there.
    scope.version === 'v3' ? new Map() : getExternalSettlementsByArcMarketIds(recordIds).catch(() => new Map()),
    eventForecastsEnabled() ? getEventForecastSummaries(recordIds, scope).catch(() => new Map<string, ForecastSummary>()) : Promise.resolve(new Map<string, ForecastSummary>()),
  ]);
  return records.map((record) => {
    const display = displayRows.get(record.marketId);
    const analysis = withEventForecast(display?.analysis, forecasts.get(record.marketId));
    const externalSettlement = externalSettlements.get(record.marketId.toLowerCase());
    const category = display?.category
      ? (display.category.toUpperCase() as MarketCategory)
      : CATEGORY_BY_ID[record.categoryId] ?? 'CRYPTO';

    return {
      marketId: record.marketId,
      network: scope.network,
      protocolVersion: 2,
      contractAddress: record.marketAddress,
      category,
      question: display?.question ?? `Probex V2 market ${record.marketId.slice(0, 10)}...`,
      resolutionTime: record.closeTime,
      // V2 has no follow/fade pools. followPool carries the collateral locked in the market (its total liquidity) and
      // fadePool is 0, so a total reads correctly. Never read these as a split: the price comes from the AMM reserves.
      followPool: record.collateralLiability,
      fadePool: '0',
      resolved: record.marketState === 'RESOLVED' || record.marketState === 'VOIDED',
      outcome: outcomeFromV2(record.outcome, followSideOf(analysis)),
      status: statusFromV2(record.marketState),
      resolvedAt: record.marketState === 'RESOLVED' || record.marketState === 'VOIDED'
        ? record.resolutionRequestedAt ?? undefined
        : undefined,
      analysis,
      resolutionReason: record.marketState === 'RESOLVED'
        ? `Resolved through V2 oracle policy ${record.oraclePolicyId}.${record.oraclePolicyVersion}.`
        : record.marketState === 'VOIDED'
          ? 'Voided under the V2 delayed-resolution policy.'
          : undefined,
      proof: {
        marketAddress: record.marketAddress,
        ammAddress: record.ammAddress,
        yesTokenAddress: record.yesTokenAddress,
        noTokenAddress: record.noTokenAddress,
        collateralAddress: record.collateralAddress,
        oracleAdapterAddress: record.oracleAdapterAddress,
        categoryId: record.categoryId,
        categoryVersion: record.categoryVersion,
        oraclePolicyId: record.oraclePolicyId,
        oraclePolicyVersion: record.oraclePolicyVersion,
        feeVersion: record.feeVersion,
        metadataSchemaVersion: record.metadataSchemaVersion,
        termsHash: record.termsHash,
        resolutionSourceHash: record.resolutionSourceHash,
        ancillaryDataHash: record.ancillaryDataHash,
        metadataURI: record.metadataURI,
        liveness: record.liveness,
        voidAfter: record.voidAfter,
        tradingCutoff: record.tradingCutoff,
        closedEarlyAt: record.closedEarlyAt,
        oracleState: record.oracleState,
        oracleRequestKey: record.oracleRequestKey,
        resolutionRequestedAt: record.resolutionRequestedAt,
        indexedThroughBlock: record.updatedBlock,
        externalSettlement: externalSettlement ? {
          liveMarketId: externalSettlement.liveMarketId,
          source: externalSettlement.source,
          externalMarketId: externalSettlement.externalMarketId,
          sourceUrl: externalSettlement.sourceUrl,
          resolutionSource: externalSettlement.resolutionSource,
          status: externalSettlement.status,
          sourceOutcome: externalSettlement.sourceOutcome,
          sourceOutcomeObservedAt: externalSettlement.sourceOutcomeObservedAt,
          createTxHash: externalSettlement.createTxHash,
          errorMessage: externalSettlement.errorMessage,
        } : undefined,
      },
    };
  });
}
