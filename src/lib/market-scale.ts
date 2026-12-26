/**
 * Text for the markets-page scale: the market number, the AI forecast and (X Intents) the X lean on one 0–100 line.
 * All inputs are 0–1 probabilities. A V1 market's number is its pool share, not a price, and is named as such.
 * Pure functions, no I/O.
 */
export type ScalePriceKind = 'price' | 'pool';

const pct = (v: number) => Math.round(v * 100);

/** "Gap 34 pts · AI below the price", or null when either number is missing. */
export function gapNote(ai: number | null, market: number | null, kind: ScalePriceKind): string | null {
  if (ai === null || market === null) return null;
  const noun = kind === 'pool' ? 'the pool share' : 'the price';
  const gap = pct(ai) - pct(market);
  if (gap === 0) return `AI agrees with ${noun}`;
  return `Gap ${Math.abs(gap)} pts · AI ${gap < 0 ? 'below' : 'above'} ${noun}`;
}

/** Coarse time to close: the two largest units, no ticking seconds. */
export function closesInLabel(secondsLeft: number): string {
  if (secondsLeft <= 0) return 'Closed';
  if (secondsLeft < 60) return 'Closes in under a minute';
  const d = Math.floor(secondsLeft / 86400);
  const h = Math.floor((secondsLeft % 86400) / 3600);
  const m = Math.floor((secondsLeft % 3600) / 60);
  if (d > 0) return `Closes in ${d}d${h ? ` ${h}h` : ''}`;
  if (h > 0) return `Closes in ${h}h${m ? ` ${m}m` : ''}`;
  return `Closes in ${m}m`;
}

/** Finished markets needed before the record means anything. */
export const TRACK_RECORD_MIN_SAMPLE = 20;

/**
 * The AI record in one line, the same on every page: finished markets where the middle AI forecast was on the winning side,
 * as the Analytics page counts them. Null when nothing has been counted yet.
 */
export function aiRecordText(record: { right: number; total: number } | null): { value: string; note: string } | null {
  if (!record || record.total === 0) return null;
  const few = record.total < TRACK_RECORD_MIN_SAMPLE ? ' Too few to judge yet.' : '';
  return { value: `${record.right} of ${record.total}`, note: `finished markets called right.${few}` };
}
