import { describe, expect, it } from 'vitest';
import { tradeDaysInWords } from '@/lib/trade-days';

const day = (d: number, usdc: number, trades = 1) => ({ day: `2027-01-0${d}`, usdc, trades });

describe('the trading chart in words', () => {
  it('says the total, the busiest day and how the last day compares with the one before', () => {
    const words = tradeDaysInWords([day(1, 10), day(2, 0, 0), day(3, 30.5), day(4, 12.25)])!;
    expect(words).toContain('$52.75 in total on 3 days');
    expect(words).toMatch(/busiest was .*3.* with \$30\.50/);
    expect(words).toMatch(/last, .*4.*, had \$12\.25: \$18\.25 less than/);
  });
  it('compares in cents and says when nothing changed', () => {
    expect(tradeDaysInWords([day(1, 5), day(2, 5.001)])).toContain('the same as');
    expect(tradeDaysInWords([day(1, 5), day(2, 6)])).toContain('$1.00 more than');
  });
  it('says nothing about fewer than two days with trades', () => {
    expect(tradeDaysInWords([day(1, 5), day(2, 0, 0)])).toBeNull();
  });
});
