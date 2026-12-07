import { eventForecastsEnabled } from './flags';

export type AgentStyle = {
  id: string; name: string; description: string; reasoningStyle: string;
  /** How this agent reasons on event markets (no price snapshot, only an evidence brief). */
  eventReasoningStyle?: string;
  provider?: 'xai';
};

const BASE_RATE = 'Start from the outside view: how often do events like this one happen, or resolve YES, in comparable past cases? Anchor on that base rate, then adjust only for specific facts in the brief.';
const INSIDE_VIEW = 'Use the inside view: weigh the specific, latest facts and the schedule in the brief against the deadline. Say what is still missing and how much it matters.';
const RED_TEAM = 'Be the contrarian: argue the strongest case that this will NOT happen as asked (or resolves NO) before you consider YES. Look for failure cases, delays and ambiguity in how it settles.';

export const AGENT_STYLES: readonly AgentStyle[] = [
  { id: 'macro', name: 'Macro Analyst Agent', description: 'Broader economic and market context.', reasoningStyle: 'Evaluate broad market context. Explicitly acknowledge economic data missing from the snapshot.', eventReasoningStyle: BASE_RATE },
  { id: 'technical', name: 'Technical Signal Agent', description: 'Price action, momentum, and volatility.', reasoningStyle: 'Evaluate price action, momentum and volatility. Do not invent chart history or indicators absent from the snapshot.', eventReasoningStyle: INSIDE_VIEW },
  { id: 'contrarian', name: 'Contrarian Risk Agent', description: 'Contradictory evidence and failure cases.', reasoningStyle: 'Stress-test the market thesis and focus on contradictory evidence, uncertainty and failure cases.', eventReasoningStyle: RED_TEAM },
  // A second, independent model family (xAI) so its forecasts can be compared with ours.
  { id: 'grok', name: 'Grok Agent (xAI)', description: 'Independent forecast from xAI Grok.', reasoningStyle: 'Give your own independent, calibrated forecast. Weigh evidence for and against equally.', eventReasoningStyle: 'Give your own independent, calibrated forecast. Weigh evidence for and against equally.', provider: 'xai' },
];

/**
 * Three Grok styles for when xAI is the only provider configured (ENABLE_EVENT_FORECASTS). They are separate prompts on
 * ONE model family, so they are not independent forecasters; pages say so (see forecast-summary.ts).
 * Ids must not start with another style id plus '-' (generation matches recorded signals by `${id}-` prefix), so
 * no `grok-`, `macro-`, `technical-`, `contrarian-` or `baseline-` here.
 */
export const GROK_EVENT_STYLES: readonly AgentStyle[] = [
  { id: 'base-rate', name: 'Base Rate Agent (Grok)', description: 'Outside view: how often events like this happen.', reasoningStyle: BASE_RATE, eventReasoningStyle: BASE_RATE, provider: 'xai' },
  { id: 'inside-view', name: 'Inside View Agent (Grok)', description: 'Inside view: the latest specific facts and schedule.', reasoningStyle: INSIDE_VIEW, eventReasoningStyle: INSIDE_VIEW, provider: 'xai' },
  { id: 'red-team', name: 'Red Team Agent (Grok)', description: 'Contrarian: the strongest case against.', reasoningStyle: RED_TEAM, eventReasoningStyle: RED_TEAM, provider: 'xai' },
];

const hasText = () => Boolean(process.env.GEMINI_API_KEY?.startsWith('AIzaSy') || process.env.GROQ_API_KEY);
const hasXai = () => Boolean(process.env.XAI_API_KEY);

/**
 * Agents that can run now: only those whose provider is configured (Gemini key starting AIzaSy, or Groq, or xAI).
 * With ENABLE_EVENT_FORECASTS and only xAI configured, the three Grok styles replace the list (the legacy Grok agent
 * would be a fourth copy of the same model).
 */
export function activeAgentStyles(): readonly AgentStyle[] {
  if (eventForecastsEnabled() && hasXai() && !hasText()) return GROK_EVENT_STYLES;
  return AGENT_STYLES.filter((style) => (style.provider === 'xai' ? hasXai() : hasText()));
}

/** How many signals make a market's coverage complete. */
export function expectedSignalCount(): number {
  return activeAgentStyles().length;
}
