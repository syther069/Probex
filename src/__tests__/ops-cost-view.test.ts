import { describe, expect, it } from 'vitest';
import { balanceLine, limitRows, usd } from '@/app/ops/costs/cost-view';
import { budgetConfig } from '@/lib/ai-usage';

const spend = { xIntentsDay: 1.25, xIntentsMonth: 9, globalDay: 2, globalMonth: 20, sinceBalance: 6 };

describe('cost view', () => {
  it('formats money with enough places for small calls', () => {
    expect([usd(0), usd(0.0042), usd(0.25), usd(12.5)]).toEqual(['$0.00', '$0.0042', '$0.25', '$12.50']);
  });

  it('shows the balance as unknown unless the owner entered one, then as an estimate from that entry', () => {
    expect(balanceLine(budgetConfig({}), spend)).toMatchObject({ value: 'unknown', source: 'unknown' });
    expect(balanceLine(budgetConfig({}), spend).note).toMatch(/no balance API/);
    const entered = balanceLine(budgetConfig({ XAI_CREDIT_BALANCE_USD: '20', XAI_CREDIT_BALANCE_AT: '2026-12-01' }), spend);
    expect(entered).toMatchObject({ value: '$14.00', source: 'estimated' });
    expect(entered.note).toMatch(/\$20\.00 you entered for 2026-12-01, less \$6\.00 recorded since/);
  });

  it('lists only the configured limits, with what is recorded against each and what is left', () => {
    expect(limitRows(budgetConfig({}), spend)).toEqual([]);
    const rows = limitRows(budgetConfig({ X_INTENTS_DAILY_BUDGET_USD: '3', AI_MONTHLY_BUDGET_USD: '50' }), spend);
    expect(rows).toEqual([
      { name: 'X Intents, today', limit: '$3.00', used: '$1.25', left: '$1.75' },
      { name: 'All AI, this month', limit: '$50.00', used: '$20.00', left: '$30.00' },
    ]);
    expect(limitRows(budgetConfig({ X_INTENTS_DAILY_BUDGET_USD: '1' }), spend)[0].left).toBe('$0.00');
  });
});
