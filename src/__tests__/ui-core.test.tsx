import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import Button from '@/components/ui/Button';
import Chip from '@/components/ui/Chip';
import Tooltip from '@/components/ui/Tooltip';
import Card from '@/components/ui/Card';
import Skeleton from '@/components/ui/Skeleton';
import EmptyState from '@/components/ui/EmptyState';

const html = (node: React.ReactElement) => renderToStaticMarkup(node);

describe('Button', () => {
  it('maps each variant to its role colors', () => {
    expect(html(<Button>Go</Button>)).toContain('bg-cta text-on-cta');
    expect(html(<Button variant="yes">Yes</Button>)).toContain('bg-yes text-on-yes');
    expect(html(<Button variant="no">No</Button>)).toContain('bg-no text-on-no');
    expect(html(<Button variant="secondary">S</Button>)).toContain('border-rule-strong');
  });

  it('marks loading buttons busy and keeps them a button', () => {
    const out = html(<Button loading>Buying</Button>);
    expect(out).toMatch(/^<button/);
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain('type="button"');
  });

  it('renders a link when given href', () => {
    expect(html(<Button href="/markets">Open markets</Button>)).toMatch(/^<a[^>]+href="\/markets"/);
  });
});

describe('Chip', () => {
  it('uses the AI color only for the ai tone', () => {
    expect(html(<Chip tone="ai">AI 55%</Chip>)).toContain('text-ai');
    expect(html(<Chip>Crypto</Chip>)).not.toContain('text-ai');
  });
});

describe('Tooltip', () => {
  it('links the trigger to a tooltip by id', () => {
    const out = html(<Tooltip label="Test USDC has no value"><span>Balance</span></Tooltip>);
    const id = out.match(/role="tooltip" id="([^"]+)"/)?.[1];
    expect(id).toBeTruthy();
    expect(out).toContain(`aria-describedby="${id}"`);
  });
});

describe('Card, Skeleton, EmptyState', () => {
  it('Card is a panel with a hairline rule', () => {
    expect(html(<Card>x</Card>)).toContain('bg-panel');
    expect(html(<Card>x</Card>)).toContain('border-rule');
  });

  it('Skeleton is hidden from assistive tech', () => {
    expect(html(<Skeleton className="h-4" />)).toContain('aria-hidden="true"');
  });

  it('EmptyState shows title, body and action', () => {
    const out = html(<EmptyState title="No positions yet" body="Trade a market to see it here." action={<a href="/markets">Browse markets</a>} />);
    expect(out).toContain('No positions yet');
    expect(out).toContain('Trade a market to see it here.');
    expect(out).toContain('Browse markets');
  });
});
