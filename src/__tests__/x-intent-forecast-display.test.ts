import { describe, expect, it } from 'vitest';
import { hasArcSignalForecast, isMirroredVenueAnalysis } from '@/lib/market-display';
import { withEventForecast } from '@/lib/v2-market-adapter';

const summary = { probability: 30, confidence: 60, prediction: 'NO' as const, agreement: { agree: 3, total: 3, family: 'Grok' } };

describe('X Intents markets are ArcSignal markets, not mirrored venue markets', () => {
  it('only venue sources count as mirrored', () => {
    expect(isMirroredVenueAnalysis({ source: 'x-intent' } as never)).toBe(false);
    expect(isMirroredVenueAnalysis({ source: 'polymarket', thesisSide: 'YES' } as never)).toBe(true);
    expect(isMirroredVenueAnalysis({ thesisSide: 'NO' } as never)).toBe(true);
    expect(isMirroredVenueAnalysis(undefined)).toBe(false);
  });

  it('an X Intents market with a stored forecast shows it', () => {
    expect(hasArcSignalForecast({ source: 'x-intent', prediction: 'NO' } as never)).toBe(true);
    expect(hasArcSignalForecast({ source: 'kalshi', prediction: 'NO' } as never)).toBe(false);
  });

  it('withEventForecast applies to X Intents markets and keeps their intent block', () => {
    const out = withEventForecast({ source: 'x-intent', xIntent: { rule: 'r' } } as never, summary) as unknown as Record<string, unknown>;
    expect(out.prediction).toBe('NO');
    expect(out.xIntent).toEqual({ rule: 'r' });
    expect(withEventForecast({ source: 'polymarket', thesisSide: 'YES' } as never, summary)).toEqual({ source: 'polymarket', thesisSide: 'YES' });
  });
});
