import type { BudgetConfig, SpendSummary } from '@/lib/ai-usage';

/** Where a figure comes from, shown next to it. */
export type FigureSource = 'billed' | 'estimated' | 'configured' | 'unknown';

export const SOURCE_LABEL: Record<FigureSource, string> = {
  billed: 'billed by xAI',
  estimated: 'estimated',
  configured: 'your setting',
  unknown: 'unknown',
};

export function usd(n: number): string {
  const v = Math.max(0, n);
  return v > 0 && v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`;
}

/** xAI has no balance API: the balance is unknown unless the owner entered one, and then it is an estimate. */
export function balanceLine(c: BudgetConfig, s: SpendSummary | null): { value: string; source: FigureSource; note: string } {
  if (c.balanceUsd === null) {
    return {
      value: 'unknown', source: 'unknown',
      note: 'xAI has no balance API. Read it on console.x.ai and set XAI_CREDIT_BALANCE_USD and XAI_CREDIT_BALANCE_AT to track it here.',
    };
  }
  const since = s?.sinceBalance ?? 0;
  const day = c.balanceAt ? c.balanceAt.slice(0, 10) : 'an unknown date';
  return {
    value: usd(c.balanceUsd - since), source: 'estimated',
    note: `${usd(c.balanceUsd)} you entered for ${day}, less ${usd(since)} recorded since.${s ? '' : ' Nothing is recorded until migration 017 is applied.'}`,
  };
}

/** One row per configured limit: the limit (your setting), what is recorded against it (billed, estimated, held), what is left. */
export function limitRows(c: BudgetConfig, s: SpendSummary | null): { name: string; limit: string; used: string; left: string }[] {
  const rows: [string, number | null, number][] = [
    ['X Intents, today', c.dailyUsd, s?.xIntentsDay ?? 0],
    ['X Intents, this month', c.monthlyUsd, s?.xIntentsMonth ?? 0],
    ['All AI, today', c.globalDailyUsd, s?.globalDay ?? 0],
    ['All AI, this month', c.globalMonthlyUsd, s?.globalMonth ?? 0],
  ];
  return rows.filter(([, limit]) => limit !== null)
    .map(([name, limit, used]) => ({ name, limit: usd(limit as number), used: usd(used), left: usd((limit as number) - used) }));
}

export const MODE_TEXT: Record<string, string> = {
  normal: 'Normal: more than half of the tightest limit is left. Everything runs.',
  efficient: 'Efficient: 25 to 50% left. No backfill of older drafts.',
  conservation: 'Conservation: 10 to 25% left. No trending scan, at most 3 other-side write-ups, no backfill.',
  critical: 'Critical: under 10% left. X Intents makes no paid call.',
  exhausted: 'Exhausted: a limit is used up. X Intents makes no paid call.',
  unconfigured: 'No limit is set. With enforcement on, X Intents makes no paid call; with it off, usage is only recorded.',
};
