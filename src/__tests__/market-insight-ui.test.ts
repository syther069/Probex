import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AiVsMarket } from '@/components/signals/SignalIntelligence';

describe('AiVsMarket', () => {
  it('shows both numbers and the direction of the gap', () => {
    const html = renderToStaticMarkup(createElement(AiVsMarket, { aiMedian: 0.7, marketProbability: 0.5 }));
    for (const text of ['AI median', '70.0%', 'Market price', '50.0%', '+20.0 pts', 'more confident in YES']) expect(html).toContain(text);
    expect(html).toContain('have not reliably beaten market prices');
  });
  it('says so when they agree', () => {
    const html = renderToStaticMarkup(createElement(AiVsMarket, { aiMedian: 0.52, marketProbability: 0.5 }));
    expect(html).toContain('AI and the market agree');
  });
  it('renders nothing for invalid input', () => {
    expect(renderToStaticMarkup(createElement(AiVsMarket, { aiMedian: Number.NaN, marketProbability: 0.5 }))).toBe('');
  });
});

