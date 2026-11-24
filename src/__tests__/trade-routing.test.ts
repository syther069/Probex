import { describe, expect, it } from 'vitest';
import { sideForToken, winningToken } from '@/lib/market-display';
import { outcomeFromV2 } from '@/lib/v2-market-adapter';
import { questionOutcome } from '@/lib/market-insight';

describe('sideForToken: the on-chain V1 side (0 follow, 1 fade) that buys a token', () => {
  it('AI picks NO: Buy NO is follow (0), Buy YES is fade (1)', () => {
    expect(sideForToken('NO', 'NO')).toBe(0);
    expect(sideForToken('YES', 'NO')).toBe(1);
  });
  it('AI picks YES, or no follow side stored (contract default YES)', () => {
    expect(sideForToken('YES', 'YES')).toBe(0);
    expect(sideForToken('NO', undefined)).toBe(1);
  });
});

describe('winningToken: the token that won, from the product outcome label', () => {
  it('maps FOLLOW/FADE through the follow side', () => {
    expect(winningToken('FOLLOW', 'NO')).toBe('NO');
    expect(winningToken('FADE', 'NO')).toBe('YES');
    expect(winningToken('FOLLOW', undefined)).toBe('YES');
  });
  it('names no winner without a recorded result', () => {
    for (const o of ['PENDING', 'CANCELLED', undefined, '']) expect(winningToken(o, 'NO')).toBeNull();
  });
  it('round-trips the V2 question result through outcomeFromV2 for every follow side', () => {
    for (const result of ['YES', 'NO'] as const) {
      for (const followSide of ['YES', 'NO', undefined]) {
        const label = outcomeFromV2(result, followSide);
        expect(winningToken(label, followSide)).toBe(result);
        const productNum = label === 'FOLLOW' ? 1 : 2;
        const yesFollows = followSide !== 'NO';
        expect(questionOutcome(productNum, yesFollows)).toBe(result === 'YES' ? 1 : 2);
      }
    }
  });
});
