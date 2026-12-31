/** What a visitor reads about an order: matched, on its way, or waiting. */
import { formatNumber } from '@/lib/format-time';
import { closedText } from './messages';
import type { OrderView } from './types';

const TWO = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
/** Two decimals, cut off and never rounded up, so nothing looks more than it is. */
export const amountText = (raw: bigint, unit: string): string => `${formatNumber(Number(raw / 10_000n) / 100, TWO)} ${unit}`;
/** The most something can cost: rounded up. */
export const atMostText = (raw: bigint, unit: string): string => amountText(raw + 9_999n, unit);

/** What was really paid, to the last unit. */
export const exactText = (raw: bigint, unit: string): string => `${formatNumber(Number(raw) / 1e6, { minimumFractionDigits: 2, maximumFractionDigits: 6 })} ${unit}`;

export const orderName = (o: Pick<OrderView, 'buy' | 'yes' | 'priceCents'>): string => `${o.buy ? 'Buy' : 'Sell'} ${o.yes ? 'YES' : 'NO'} at ${o.priceCents}¢`;

/** What Arc confirmed so far, in one sentence; null when nothing was matched. */
export function matchedText(o: OrderView, unit: string): string | null {
  if (o.filled === 0n) return null;
  const token = o.yes ? 'YES' : 'NO';
  const [usdc, fee, seen] = o.fills.reduce(([u, f, a], x) => [u + x.usdc, f + x.fee, a + x.amount], [0n, 0n, 0n]);
  const what = `You ${o.buy ? 'bought' : 'sold'} ${amountText(o.filled, token)}`;
  // Without every fill the sum would be wrong, so it is left out.
  if (seen !== o.filled) return `${what}.`;
  return `${what} for ${exactText(usdc, unit)}${fee > 0n ? ` and ${o.buy ? 'paid' : 'gave'} ${exactText(fee, unit)} as the fee` : ', without a fee'}.`;
}

export type Result = { tone: 'done' | 'busy' | 'waiting' | 'closed'; title: string; text: string };

/** The answer to "what happened to my order?". `full` says which limit is reached (limits.ts), for a buy that waits because of it. */
export function orderResult(o: OrderView, unit: string, full: string | null = null): Result {
  const matched = matchedText(o, unit);
  if (o.state === 'done') return { tone: 'done', title: 'Matched', text: matched ?? '' };
  if (o.state === 'matched' || o.state === 'sent') return { tone: 'busy', title: 'Matched, not confirmed yet', text: 'Someone took the other side. The match is on its way to Arc, and this page shows when it is confirmed.' };
  if (o.state === 'closed') return { tone: 'closed', title: closedText(o.reason), text: matched ?? 'Nothing was matched, and nothing left your wallet.' };
  if (full && o.buy) return { tone: 'waiting', title: matched ? 'Matched in part, then a limit was reached' : 'Waiting, because a limit is reached', text: `${matched ? `${matched} ` : ''}${full} ${matched ? 'The rest of your order' : 'Your order'} waits until somebody sells or there is room again. Your USDC stays in your wallet. You can cancel it on this page.` };
  const rest = amountText(o.amount - o.filled, o.yes ? 'YES' : 'NO');
  return matched
    ? { tone: 'waiting', title: 'Matched in part', text: `${matched} The other ${rest} wait for someone to take the other side.` }
    : { tone: 'waiting', title: 'Waiting for someone to take the other side', text: `Your order is on the list. ${o.buy ? 'Your USDC stays in your wallet' : 'You keep your tokens'} until it is matched. You can cancel it on this page.` };
}
