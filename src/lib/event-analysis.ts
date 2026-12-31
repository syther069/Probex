/** How a stored AI forecast becomes part of a market, the same on both networks. Pure, and safe for the browser. */
import type { ForecastSummary } from '@/lib/signal-intelligence/forecast-summary';
import { isMirroredVenueAnalysis, type AnalysisLike } from './market-display';
import { aiPicksYes } from './market-insight';
import type { Market, MarketOutcome } from './types';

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
