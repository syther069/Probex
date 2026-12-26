import { describe, expect, it } from 'vitest';
import { toUiMarket } from '@/lib/ui-market';
import type { SerializableMarket } from '@/lib/types';

describe('toUiMarket: marks whether the market has a real Probex forecast', () => {
  const m = (analysis: unknown) => ({
    marketId: 'M', category: 'CRYPTO', question: 'Q?', followPool: '0', fadePool: '0', resolutionTime: 1, resolved: false,
    outcome: 'PENDING', status: 'OPEN', analysis,
  }) as unknown as SerializableMarket;

  it('true for a real forecast', () => {
    expect(toUiMarket(m({ prediction: 'NO', probability: 30, confidence: 70 })).hasForecast).toBe(true);
  });
  it('false for the old keyword heuristic, a mirrored venue market, or no analysis', () => {
    expect(toUiMarket(m({ prediction: 'YES', confidence: 72, provenance: { model: 'deterministic-live-market-signal' } })).hasForecast).toBe(false);
    expect(toUiMarket(m({ source: 'polymarket', venuePrice: 0.4 })).hasForecast).toBe(false);
    expect(toUiMarket(m(undefined)).hasForecast).toBe(false);
  });
});
