/**
 * Aggregates stored agent signals into the one forecast a market page shows.
 * Pure (no I/O) so client components can import the label helpers.
 *
 * - AI forecast: the median of the agents' YES probabilities (baseline agents are never passed in).
 * - AI pick: YES when the median is 0.5 or more, else NO.
 * - Agreement: how many agents sit on the pick's side (YES side is p >= 0.5, NO side is p < 0.5).
 * - Family: the model providers behind the agents. One provider means the agents are not independent forecasters.
 */
export type AgentForecastInput = { probability: number; confidence: number; modelProvider: string };

export type ForecastAgreement = {
  agree: number;
  total: number;
  /** Display name when every agent comes from one provider (for example "Grok"), else null. */
  family: string | null;
};

export type ForecastSummary = {
  /** Median YES probability, 0-100. */
  probability: number;
  /** Median self-rated confidence, 0-100. */
  confidence: number;
  prediction: 'YES' | 'NO';
  agreement: ForecastAgreement;
};

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const FAMILY_NAMES: Record<string, string> = { xai: 'Grok', google: 'Gemini', groq: 'Groq' };

export function familyName(provider: string): string {
  return FAMILY_NAMES[provider.trim().toLowerCase()] ?? provider.trim();
}

/** Needs at least two agents: one model's number is not a crowd. Inputs use 0-1 scale. */
export function summarizeAgentForecasts(signals: AgentForecastInput[], minimum = 2): ForecastSummary | null {
  const valid = signals.filter((s) => Number.isFinite(s.probability) && s.probability >= 0 && s.probability <= 1);
  if (valid.length < minimum) return null;
  const mid = median(valid.map((s) => s.probability));
  const prediction = mid >= 0.5 ? 'YES' : 'NO';
  const agree = valid.filter((s) => (s.probability >= 0.5) === (prediction === 'YES')).length;
  const providers = new Set(valid.map((s) => s.modelProvider.trim().toLowerCase()));
  const confidences = valid.filter((s) => Number.isFinite(s.confidence)).map((s) => s.confidence);
  return {
    probability: Math.round(mid * 1000) / 10,
    confidence: confidences.length ? Math.round(median(confidences) * 100) : 50,
    prediction,
    agreement: { agree, total: valid.length, family: providers.size === 1 ? familyName(valid[0].modelProvider) : null },
  };
}

/** "2 of 3 agents agree" */
export function agreementLabel(a: ForecastAgreement): string {
  return `${a.agree} of ${a.total} agents agree`;
}

/** "3 Grok agents (one model family)" or null when the agents come from different providers. */
export function familyLabel(a: ForecastAgreement): string | null {
  return a.family ? `${a.total} ${a.family} agents (one model family)` : null;
}
