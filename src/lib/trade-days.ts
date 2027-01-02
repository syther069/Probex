import { formatUsd } from '@/components/ui/format';
import { formatShortDate } from '@/lib/format-time';
import type { TradeDay } from '@/lib/analytics';

/** What the chart of the trading days shows, in a sentence or two. Only from its own numbers; null for fewer than two days with trades. */
export function tradeDaysInWords(days: readonly TradeDay[]): string | null {
  const traded = days.filter((d) => d.trades > 0);
  if (traded.length < 2) return null;
  const total = traded.reduce((sum, d) => sum + d.usdc, 0);
  const best = traded.reduce((a, b) => (b.usdc > a.usdc ? b : a));
  const [before, last] = traded.slice(-2);
  // In cents, as they are written, so "the same" is what a reader sees.
  const change = Math.round(last.usdc * 100) - Math.round(before.usdc * 100);
  const compared = change === 0 ? 'the same as' : `${formatUsd(Math.abs(change) / 100)} ${change > 0 ? 'more' : 'less'} than`;
  return `${formatUsd(total)} in total on ${traded.length} days. The busiest was ${formatShortDate(best.day)} with ${formatUsd(best.usdc)}. `
    + `The last, ${formatShortDate(last.day)}, had ${formatUsd(last.usdc)}: ${compared} ${formatShortDate(before.day)}, the day with trades before it.`;
}
