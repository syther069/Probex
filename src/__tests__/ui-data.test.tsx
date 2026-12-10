import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { formatCents, formatPct, formatUsdc, usdcUnit } from '@/components/ui/format';
import Price from '@/components/ui/Price';
import AiValue from '@/components/ui/AiValue';
import ProbabilityBar from '@/components/ui/ProbabilityBar';
import Tabs from '@/components/ui/Tabs';
import Segmented from '@/components/ui/Segmented';
import AmountInput from '@/components/ui/AmountInput';
import Input from '@/components/ui/Input';
import { Table, Td, Th, Tr } from '@/components/ui/Table';

const html = (node: React.ReactElement) => renderToStaticMarkup(node);
const noop = () => {};

describe('format helpers', () => {
  it('shows a dash for missing or invalid prices', () => {
    expect(formatCents(null)).toBe('—');
    expect(formatCents(undefined)).toBe('—');
    expect(formatCents(Number.NaN)).toBe('—');
    expect(formatPct(undefined)).toBe('—');
    expect(formatPct(Number.POSITIVE_INFINITY)).toBe('—');
  });

  it('formats probabilities as cents and percent', () => {
    expect(formatCents(0.62)).toBe('62c');
    expect(formatCents(0.005)).toBe('<1c');
    expect(formatPct(0.555)).toBe('56%');
    expect(formatPct(0.555, 1)).toBe('55.5%');
  });

  it('labels test USDC only on testnet', () => {
    expect(formatUsdc(1234.5, { test: true })).toBe('$1,234.50 test USDC');
    expect(formatUsdc(10, { test: false })).toBe('$10.00 USDC');
    expect(usdcUnit(true)).toBe('test USDC');
    expect(usdcUnit(false)).toBe('USDC');
    expect(formatUsdc(null, { test: true })).toBe('—');
  });
});

describe('Price and AiValue', () => {
  it('renders a dash and never NaN for a missing price', () => {
    const out = html(<Price value={null} />);
    expect(out).toContain('—');
    expect(out).not.toContain('NaN');
  });

  it('uses mono tabular figures', () => {
    expect(html(<Price value={0.62} />)).toMatch(/font-mono[^"]*num|num[^"]*font-mono/);
  });

  it('AI values are gold', () => {
    expect(html(<AiValue value={0.55} />)).toContain('text-ai');
    expect(html(<AiValue value={null} />)).toContain('—');
  });

  it('probability bar exposes its value and survives null', () => {
    expect(html(<ProbabilityBar yes={0.62} />)).toContain('aria-valuenow="62"');
    expect(html(<ProbabilityBar yes={null} />)).not.toContain('NaN');
  });
});

describe('Tabs and Segmented', () => {
  const items = [{ id: 'ai', label: 'AI forecast' }, { id: 'research', label: 'Research' }];

  it('tabs have one selected tab and roving tabindex', () => {
    const out = html(<Tabs items={items} value="research" onChange={noop} />);
    expect(out).toContain('role="tablist"');
    expect(out.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(out.match(/tabindex="0"/g)).toHaveLength(1);
  });

  it('segmented is a radiogroup', () => {
    const out = html(<Segmented items={items} value="ai" onChange={noop} label="View" />);
    expect(out).toContain('role="radiogroup"');
    expect(out.match(/aria-checked="true"/g)).toHaveLength(1);
  });
});

describe('Inputs and table', () => {
  it('input links label, hint and error', () => {
    const out = html(<Input label="Amount" hint="Minimum $1" error="Enter an amount" />);
    expect(out).toMatch(/<label[^>]+for="([^"]+)"/);
    expect(out).toContain('aria-invalid="true"');
    expect(out).toContain('Enter an amount');
  });

  it('amount input shows balance and a Max action', () => {
    const out = html(<AmountInput value="" onChange={noop} balance={12.5} onMax={noop} testnet />);
    expect(out).toContain('Max');
    expect(out).toContain('$12.50 test USDC');
    expect(out).toContain('inputMode="decimal"');
  });

  it('numeric cells align right with tabular figures', () => {
    const out = html(<Table><tbody><Tr><Th>Price</Th><Td numeric>62c</Td></Tr></tbody></Table>);
    expect(out).toMatch(/<td[^>]+text-right[^>]+num|<td[^>]+num[^>]+text-right/);
  });
});

describe('Countdown', () => {
  it('formats remaining time and closed markets', async () => {
    const { formatRemaining } = await import('@/components/ui/Countdown');
    expect(formatRemaining(Number.NaN)).toBe('—');
    expect(formatRemaining(0)).toBe('Closed');
    expect(formatRemaining(90 * 60_000)).toBe('1h 30m');
    expect(formatRemaining((2 * 1440 + 3 * 60) * 60_000)).toBe('2d 3h');
  });
});
