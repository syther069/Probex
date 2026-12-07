import { getSql } from '@/lib/db';
import { arcChain } from '@/lib/contracts';
import { summarizeAgentForecasts, type ForecastSummary } from './forecast-summary';

/**
 * Stored AI forecast per market for the market list and page. Baseline agents (X crowd, market price) are excluded, as
 * everywhere else. A market with fewer than two agent signals has no forecast yet.
 */
export async function getEventForecastSummaries(marketIds: string[]): Promise<Map<string, ForecastSummary>> {
  const result = new Map<string, ForecastSummary>();
  if (marketIds.length === 0) return result;
  const rows = await getSql()`
    select s.market_id, s.analysis->>'probability' as probability, s.analysis->>'confidence' as confidence,
      s.analysis->>'modelProvider' as model_provider
    from ai_signals s join markets_index m on m.market_id = s.market_id and m.chain_id = ${arcChain.id}
    where s.market_id = any(${marketIds}) and s.agent_id not like 'baseline-%'`;
  const byMarket = new Map<string, { probability: number; confidence: number; modelProvider: string }[]>();
  for (const row of rows) {
    const list = byMarket.get(String(row.market_id)) ?? [];
    list.push({ probability: Number(row.probability), confidence: Number(row.confidence), modelProvider: String(row.model_provider ?? '') });
    byMarket.set(String(row.market_id), list);
  }
  for (const [id, list] of byMarket) {
    const summary = summarizeAgentForecasts(list);
    if (summary) result.set(id, summary);
  }
  return result;
}
