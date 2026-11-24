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
