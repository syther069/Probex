import { describe, expect, it } from 'vitest';
import { aiPickLabel, positionLabel, priceDisplay, tradeButton } from '@/lib/market-display';
import { sideBuysYes } from '@/lib/market-insight';

describe('aiPickLabel: the AI pick is always shown as YES or NO', () => {
  it.each([
    ['YES', 'YES'], ['yes', 'YES'], ['FOLLOW', 'YES'],
    ['NO', 'NO'], ['no', 'NO'], ['FADE', 'NO'],
  ])('%s → %s (same rule as aiPicksYes)', (pick, expected) => {
    expect(aiPickLabel(pick)).toBe(expected);
  });

  it.each([[undefined], [null], ['']])('no pick (%s) → null, never an invented YES', (pick) => {
    expect(aiPickLabel(pick)).toBeNull();
  });
});

describe('tradeButton: Buy YES / Buy NO first, Follow/Fade as a hint', () => {
  it.each([
    ['YES', 'YES', 'Buy YES', 'Follows the AI'],
    ['YES', 'NO', 'Buy NO', 'Against the AI'],
    ['NO', 'YES', 'Buy YES', 'Against the AI'],
    ['NO', 'NO', 'Buy NO', 'Follows the AI'],
  ] as const)('AI picks %s, token %s → %s (%s)', (aiPick, token, label, hint) => {
    expect(tradeButton({ token, aiPick })).toEqual({ label, hint });
  });

  it('agrees with sideBuysYes for every combination', () => {
    for (const aiPick of ['YES', 'NO'] as const) {
      for (const token of ['YES', 'NO'] as const) {
        const follows = tradeButton({ token, aiPick }).hint === 'Follows the AI';
        expect(sideBuysYes(follows ? 'FOLLOW' : 'FADE', aiPick)).toBe(token === 'YES');
      }
    }
  });

  it('has no hint when there is no AI pick', () => {
    expect(tradeButton({ token: 'NO', aiPick: null })).toEqual({ label: 'Buy NO', hint: null });
  });
});

describe('positionLabel', () => {
  it.each([
    ['YES', 'YES', 'YES position (follows the AI)'],
    ['NO', 'YES', 'YES position (against the AI)'],
    ['NO', 'NO', 'NO position (follows the AI)'],
    [null, 'NO', 'NO position'],
  ] as const)('AI %s, token %s → %s', (aiPick, token, expected) => {
    expect(positionLabel({ token, aiPick })).toBe(expected);
  });
});

describe('priceDisplay: each kind of number has its own label and scale', () => {
  it('V2 price is a 0–1 YES probability shown as cents per share', () => {
    expect(priceDisplay({ kind: 'v2-price', yesProbability: 0.62 })).toEqual({ label: 'Market price', text: 'YES 62¢ · NO 38¢' });
  });

  it('V1 pool share is a split of the pools, not a probability', () => {
    expect(priceDisplay({ kind: 'v1-pool', yesShare: 0.25 })).toEqual({ label: 'Pool share', text: 'YES side 25% · NO side 75%' });
  });

  it('venue odds name their source', () => {
    expect(priceDisplay({ kind: 'venue-odds', yesProbability: 0.4, source: 'Polymarket' })).toEqual({ label: 'Polymarket odds', text: 'YES 40% · NO 60%' });
  });

  it('AI forecast always states the YES probability, so a NO pick never reads as "NO 30%"', () => {
    expect(priceDisplay({ kind: 'ai-forecast', yesProbability: 0.3 })).toEqual({ label: 'AI forecast', text: '30% YES' });
  });

  it('confidence is labeled as self-rated, not as a probability', () => {
    expect(priceDisplay({ kind: 'confidence', percent: 72 })).toEqual({ label: 'Self-rated confidence', text: '72%' });
  });

  it.each([
    [{ kind: 'v2-price', yesProbability: 62 }],
    [{ kind: 'ai-forecast', yesProbability: 70 }],
    [{ kind: 'v1-pool', yesShare: 1.4 }],
    [{ kind: 'venue-odds', yesProbability: -0.1, source: 'Kalshi' }],
    [{ kind: 'confidence', percent: 0.72 }],
    [{ kind: 'confidence', percent: 140 }],
    [{ kind: 'v2-price', yesProbability: Number.NaN }],
  ] as const)('refuses a value on the wrong scale or invalid: %j', (input) => {
    expect(priceDisplay(input as never)).toBeNull();
  });
});

import { aiForecastYes, hasArcSignalForecast } from '@/lib/market-display';

describe('hasArcSignalForecast: only a real ArcSignal forecast counts as AI output', () => {
  it('is true for a normal AI analysis with a pick', () => {
    expect(hasArcSignalForecast({ prediction: 'NO', probability: 30, confidence: 70 })).toBe(true);
  });
  it.each([
    ['no analysis', undefined],
    ['no pick', { probability: 30, confidence: 70 }],
    ['old promoted row (keyword heuristic)', { prediction: 'YES', probability: 0, confidence: 72, provenance: { model: 'deterministic-live-market-signal' } }],
    ['new promoted row (venue price only)', { source: 'polymarket', venuePrice: 0.4 }],
  ])('is false for %s', (_name, analysis) => {
    expect(hasArcSignalForecast(analysis as never)).toBe(false);
  });
});

describe('aiForecastYes: the stored 0-100 AI probability as a 0-1 YES forecast', () => {
  it('converts a real forecast', () => {
    expect(aiForecastYes({ prediction: 'NO', probability: 30, confidence: 70 })).toBe(0.3);
  });
  it('is null without a real forecast or for an invalid value', () => {
    expect(aiForecastYes({ prediction: 'YES', probability: 0, confidence: 72, provenance: { model: 'deterministic-live-market-signal' } } as never)).toBeNull();
    expect(aiForecastYes({ prediction: 'YES', probability: 140, confidence: 72 })).toBeNull();
    expect(aiForecastYes(undefined)).toBeNull();
  });
});

import { aiSummary, stakeToken } from '@/lib/market-display';

describe('aiSummary: a UI market\'s AI fields, labeled, with no bare %', () => {
  it('pick, forecast as YES probability, and self-rated confidence for a real forecast', () => {
    expect(aiSummary({ hasForecast: true, agentPick: 'NO', probability: 30, confidence: 72 })).toEqual({
      pick: 'NO', forecast: 'AI forecast 30% YES', confidence: 'Self-rated confidence 72%',
    });
  });
  it('nothing when the market has no real forecast (mirrored or heuristic)', () => {
    expect(aiSummary({ hasForecast: false, agentPick: 'YES', probability: 50, confidence: 72 })).toEqual({
      pick: null, forecast: null, confidence: null,
    });
    expect(aiSummary({ agentPick: 'YES', probability: 50, confidence: 50 }).pick).toBeNull();
  });
});

describe('stakeToken: the token a V1 stake backs', () => {
  it('follow (0) backs the AI pick, fade (1) the other token', () => {
    expect(stakeToken(0, 'NO')).toBe('NO');
    expect(stakeToken(1, 'NO')).toBe('YES');
    expect(stakeToken(0, 'YES')).toBe('YES');
    expect(stakeToken(1, 'FADE')).toBe('YES');
  });
});

import { sideTokens } from '@/lib/market-display';

describe('sideTokens: what the follow side buys, and the real AI pick, from a stored analysis', () => {
  it('real forecast: follow token is the pick, aiPick is the pick', () => {
    expect(sideTokens({ prediction: 'NO', probability: 30, confidence: 70 })).toEqual({ followToken: 'NO', aiPick: 'NO' });
  });
  it('mirrored market: follow token is the thesis side, no AI pick', () => {
    expect(sideTokens({ source: 'polymarket', thesisSide: 'NO' } as never)).toEqual({ followToken: 'NO', aiPick: null });
  });
  it('old heuristic row: follow token from its stored prediction, no AI pick', () => {
    expect(sideTokens({ prediction: 'NO', provenance: { model: 'deterministic-live-market-signal' } })).toEqual({ followToken: 'NO', aiPick: null });
  });
  it('no analysis: follow defaults to YES (the V1 contract default), no AI pick', () => {
    expect(sideTokens(null)).toEqual({ followToken: 'YES', aiPick: null });
  });
});

describe('inlineHint', () => {
  it('lowercases only the first letter so AI keeps its capitals', async () => {
    const { inlineHint } = await import('@/lib/market-display');
    expect(inlineHint('Against the AI')).toBe('against the AI');
    expect(inlineHint('Follows the AI')).toBe('follows the AI');
  });
});
