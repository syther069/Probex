import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarketProbabilityChart } from '@/components/markets/MarketProbabilityChart';
import { detailPriceModel } from '@/components/markets/DetailTradeSummary';
import { toUiMarket } from '@/lib/ui-market';
import type { SerializableMarket } from '@/lib/types';

type Props = Parameters<typeof MarketProbabilityChart>[0];
const render = (p: Props) => renderToStaticMarkup(createElement(MarketProbabilityChart, p)).replace(/<!-- -->/g, '');
const base = { resolutionTime: 1_800_000_000, marketId: 'M-1' };

describe('MarketProbabilityChart: copy per number kind', () => {
  const v2 = detailPriceModel({ isV2: true, prediction: 'NO', followPoolRaw: 0n, fadePoolRaw: 0n, v2YesProbability: 0.62 });
  const v1 = detailPriceModel({ isV2: false, prediction: 'NO', followPoolRaw: 30_000_000n, fadePoolRaw: 70_000_000n, v2YesProbability: null });

  it('V2: titled as market price, never as a pool snapshot or Follow/Fade split', () => {
    const out = render({ ...base, model: v2, aiPick: 'NO', forecastYes: 0.3, confidence: 70 });
    expect(out).toContain('Market price');
    expect(out).toContain('YES 62¢ · NO 38¢');
    expect(out).not.toMatch(/Pool Snapshot|pool split/i);
    expect(out).not.toMatch(/FOLLOW|FADE/);
  });

  it('V1: titled as pool share, mapped to YES/NO sides', () => {
    const out = render({ ...base, model: v1, aiPick: 'NO', forecastYes: 0.3, confidence: 70 });
    expect(out).toContain('Pool share');
    expect(out).toContain('YES side 70% · NO side 30%');
    expect(out).not.toMatch(/FOLLOW|FADE/);
  });

  it('shows the AI pick as YES/NO with the forecast and self-rated confidence, labeled', () => {
    const out = render({ ...base, model: v1, aiPick: 'NO', forecastYes: 0.3, confidence: 70 });
    expect(out).toContain('AI pick');
    expect(out).toMatch(/>NO</);
    expect(out).toContain('30% YES');
    expect(out).toContain('Self-rated confidence');
  });

  it('shows "No ArcSignal forecast" and no confidence when there is no real forecast', () => {
    const out = render({ ...base, model: v2, aiPick: null, forecastYes: null, confidence: null });
    expect(out).toContain('No ArcSignal forecast');
    expect(out).not.toContain('Self-rated confidence');
  });
});

describe('toUiMarket: marks whether the market has a real ArcSignal forecast', () => {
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
