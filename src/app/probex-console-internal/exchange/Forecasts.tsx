import { forecastDatabase } from '@/lib/exchange/database';
import { forecastProblem } from '@/lib/exchange/forecast';
import type { ExchangeMarket } from '@/lib/exchange/types';
import { activeAgentStyles } from '@/lib/signal-intelligence/agents';
import { getEventForecastSummaries } from '@/lib/signal-intelligence/event-forecast-store';
import { agreementLabel, type ForecastSummary } from '@/lib/signal-intelligence/forecast-summary';
import { ActionButton } from '../ActionConfirm';
import { readOrNull } from '../ActionList';

/** `summary`: null when there is none, undefined when it could not be read. `problem`: why none can be made now. */
export function ForecastLine({ base, id, summary, agents, problem }: { base: string; id: string; summary: ForecastSummary | null | undefined; agents: number; problem: string | null }) {
  const missing = summary ? agents - summary.agreement.total : agents;
  return <div className="space-y-1.5 text-xs text-ink-2">
    <p>{summary === undefined ? 'The AI forecast could not be read just now.'
      : summary ? <>AI forecast: <strong className="text-ink">{summary.probability}% YES</strong>, {agreementLabel(summary.agreement)}.</>
        : <>It has no AI forecast{problem ? `. ${problem}` : ' yet.'}</>}</p>
    {summary !== undefined && missing > 0 && !problem
      ? <ActionButton base={base} network="mainnet" kind="forecast.make" input={{ market: id }} label={summary ? 'Ask the missing agents' : 'Make the AI forecast'} busyText="The agents are working. This can take up to 4 minutes; keep the page open." /> : null}
  </div>;
}

/** One line for each market on the list, for the page that shows them (Markets.tsx). It asks our database and pays for nothing. */
export async function forecastLines(base: string, markets: ExchangeMarket[]) {
  const scope = forecastDatabase();
  const summaries = scope ? await readOrNull('AI forecasts of mainnet', () => getEventForecastSummaries(markets.map((m) => m.id), scope)) : new Map<string, ForecastSummary>();
  return Object.fromEntries(markets.map((m) => [m.id, <ForecastLine key={m.id} base={base} id={m.id} agents={activeAgentStyles().length} problem={forecastProblem(m)} summary={summaries ? summaries.get(m.id) ?? null : undefined} />]));
}
