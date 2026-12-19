import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ChartPanel, { chartColor } from '@/components/ui/ChartPanel';

describe('ChartPanel', () => {
  it('shows the empty-state text and no chart when there is no data', () => {
    const html = renderToStaticMarkup(
      <ChartPanel title="AI accuracy" empty emptyText="Not enough settled markets yet">
        <svg data-chart />
      </ChartPanel>,
    );
    expect(html).toContain('AI accuracy');
    expect(html).toContain('Not enough settled markets yet');
    expect(html).not.toContain('<svg');
  });

  it('renders the chart when there is data', () => {
    const html = renderToStaticMarkup(
      <ChartPanel title="Volume" empty={false} emptyText="none"><svg data-chart /></ChartPanel>,
    );
    expect(html).toContain('<svg');
    expect(html).not.toContain('>none<');
  });

  it('takes series colours from the theme variables', () => {
    expect(chartColor('ai')).toBe('rgb(var(--c-ai))');
    expect(chartColor('ink-2', 0.4)).toBe('rgb(var(--c-ink-2) / 0.4)');
  });
});

import { BarSeriesChart, LineSeriesChart } from '@/components/ui/SimpleChart';

describe('SimpleChart', () => {
  const data = [{ label: 'Dec 1', a: 40, b: null }, { label: 'Dec 2', a: 55, b: 20 }, { label: 'Dec 3', a: 60, b: 30 }];

  it('draws one path per line series in theme colours, skipping missing points', () => {
    const html = renderToStaticMarkup(
      <LineSeriesChart data={data} series={[{ key: 'a', name: 'Crypto', color: 'ai' }, { key: 'b', name: 'Football', color: 'ink-2', dashed: true }]} yMax={100} unit="%" label="AI accuracy" />,
    );
    expect(html).toContain('<svg');
    expect(html).toContain('role="img"');
    expect(html.match(/<path [^>]*stroke="rgb\(var\(--c-ai\)\)"/g)).toHaveLength(1);
    expect(html).toContain('stroke-dasharray');
    expect(html).not.toContain('NaN');
  });

  it('draws one bar per value and labels the axis ends', () => {
    const html = renderToStaticMarkup(
      <BarSeriesChart data={[{ label: 'Dec 1', value: 3 }, { label: 'Dec 2', value: 0 }, { label: 'Dec 3', value: 6 }]} color="cta" label="Settled" />,
    );
    expect(html.match(/<rect /g)?.length).toBe(3);
    expect(html).toContain('Dec 1');
    expect(html).toContain('Dec 3');
    expect(html).not.toContain('NaN');
  });
});
