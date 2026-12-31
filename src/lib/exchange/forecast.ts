/**
 * The AI forecast of a mainnet market. It is the forecast of testnet, made by the same function with the same evidence search,
 * agents, prompts and record (signal-intelligence/generation.ts). Only two things differ: the words of the market come from the
 * exchange server, and the rows are in the database of mainnet (DATABASE_URL_MAINNET) with chain 5042. So a forecast of one
 * network can never be read as one of the other.
 *
 * It is made once, when the owner confirms it in the console. No page view and no schedule makes one, because it costs money.
 */
import { redactSecrets } from '@/lib/ai-usage';
import { ActionRefused, type ActionHandler } from '@/lib/admin/action-types';
import type { MarketContext } from '@/lib/market-context';
import type { DataScope } from '@/lib/market-scope';
import { activeAgentStyles } from '@/lib/signal-intelligence/agents';
import { getEventForecastSummaries } from '@/lib/signal-intelligence/event-forecast-store';
import { eventForecastsEnabled } from '@/lib/signal-intelligence/flags';
import { agreementLabel } from '@/lib/signal-intelligence/forecast-summary';
import { generateMarketSignals } from '@/lib/signal-intelligence/generation';
import { getSignals } from '@/lib/signal-intelligence/repository';
import { safeHttpUrl } from '@/lib/x-intent-display';
import { forecastDatabase, NO_DATABASE } from './database';
import { exchangeMarket } from './server';
import type { ExchangeMarket } from './types';

/** The market as the pipeline reads it. Never its price: an agent must not see one. */
function contextOf(m: ExchangeMarket): MarketContext {
  return {
    marketId: m.id, generation: 'exchange', question: m.question, category: m.category.toUpperCase(), closesAt: m.closeTime, tradingCutoff: m.tradingEnds,
    isOpen: m.trading && Date.now() / 1000 < m.tradingEnds, rules: m.rule, sourceName: m.sourceName, sourceUrl: safeHttpUrl(m.sourceUrl), ifUnclear: m.ifUnclear,
    marketYesPrice: null, aiMedian: null,
  };
}

/** Why no forecast can be made for this market now, or null. */
export function forecastProblem(m: ExchangeMarket): string | null {
  if (!eventForecastsEnabled()) return 'AI forecasts are switched off: ENABLE_EVENT_FORECASTS is not true.';
  if (activeAgentStyles().length === 0) return 'No AI provider is set up, so there is no agent to ask.';
  if (!forecastDatabase()) return NO_DATABASE;
  if (Date.now() / 1000 >= m.tradingEnds) return 'Trading has ended, so a forecast would come too late.';
  return m.trading ? null : 'This market is not open for trading now.';
}

/** The row the forecasts hang on. The id is the hash of the words and times, so they can never change under it. */
async function keepMarket(scope: DataScope, m: ExchangeMarket): Promise<void> {
  await scope.sql()`insert into markets_index (market_id, category, question, analysis_json, resolution_time, status, chain_id, protocol_version, terms_hash)
    values (${m.id}, ${m.category.toUpperCase()}, ${m.question}, '{}'::jsonb, ${m.closeTime}, 'OPEN', ${scope.chainId}, 2, ${m.termsHash})
    on conflict (market_id) do nothing`;
}

/** Makes what is missing. What is there stays, and with everything there nobody is asked and nothing is paid. */
export async function makeForecast(m: ExchangeMarket): Promise<{ recorded: number; agents: number }> {
  const problem = forecastProblem(m); const scope = forecastDatabase();
  if (problem || !scope) throw new ActionRefused(problem ?? NO_DATABASE, 503);
  await keepMarket(scope, m);
  const results = await generateMarketSignals(m.id, { elsewhere: { scope, context: contextOf(m) } });
  return { recorded: results.filter((r) => r.status === 'recorded').length, agents: results.length };
}

/** How many of the agents have a stored forecast for this market. */
async function agentsDone(scope: DataScope, id: string): Promise<number> {
  const stored = await getSignals(id, 'latest', scope);
  return activeAgentStyles().filter((style) => stored.some((s) => s.agentId.startsWith(`${style.id}-`))).length;
}

/** What it cost on testnet: 4 forecasts for 1.33 USD, and about 4 USD for 12 (December 2026). The Costs page has every call. */
const COST = 'about 0.33 USD at xAI, as on testnet';
const HASH = /^0x[0-9a-f]{64}$/;

async function marketFor(network: string, id: unknown): Promise<ExchangeMarket> {
  if (network !== 'mainnet') throw new ActionRefused('This is for mainnet markets only', 400);
  if (typeof id !== 'string' || !HASH.test(id)) throw new ActionRefused('That is not a market', 400);
  const market = await exchangeMarket(id).catch(() => { throw new ActionRefused('The exchange server does not answer, so the market cannot be read', 503); });
  if (!market) throw new ActionRefused('The exchange does not know this market', 400);
  return market;
}

/** The console's button. The passkey signs the payload, which comes from the exchange server and never from the browser. */
export const MAINNET_FORECAST: ActionHandler = {
  waits: false,
  exchange: true,
  target: (payload) => `forecast:${String(payload.market)}`,
  async prepare(network, input) {
    const market = await marketFor(network, input.market);
    const problem = forecastProblem(market); const scope = forecastDatabase();
    if (problem || !scope) throw new ActionRefused(problem ?? NO_DATABASE, 503);
    const styles = activeAgentStyles(); const done = await agentsDone(scope, market.id);
    if (done >= styles.length) throw new ActionRefused('This market already has its forecast');
    return {
      payload: { market: market.id, question: market.question, agents: styles.length },
      summary: [
        ['Market', market.question],
        ['What happens', done ? `${styles.length - done} of ${styles.length} agents are still missing. They answer from the evidence that is stored.` : `One search of X and the web, then ${styles.length} agents answer from what it found: ${styles.map((s) => s.name).join(', ')}`],
        ['Cost', done ? `less than a new one, which is ${COST}` : COST],
        ['Time', 'up to 4 minutes. Keep the page open'],
        ['After that', 'everybody sees it on the market’s page. It cannot be changed or taken back, and it counts in the record of right and wrong'],
      ],
    };
  },
  async run(network, payload) {
    const market = await marketFor(network, payload.market); const scope = forecastDatabase();
    try {
      const { agents } = await makeForecast(market);
      const summary = (await getEventForecastSummaries([market.id], scope!).catch(() => new Map())).get(market.id);
      return { status: 'done', message: `${agents} of ${agents} agents answered.${summary ? ` The forecast is ${summary.probability}% YES, ${agreementLabel(summary.agreement)}.` : ''}` };
    } catch (error) {
      if (error instanceof ActionRefused) throw error;
      const done = await agentsDone(scope!, market.id).catch(() => null);
      return { status: 'failed', message: `${done ?? 'An unknown number'} of ${String(payload.agents)} agents are stored. Press the button again: ${done ? 'it asks only the missing ones, without a new search' : 'it starts with a new search'}. (${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 160)})` };
    }
  },
};
