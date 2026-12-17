import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import GapCard, { gapSentence } from '@/app/market/[id]/sections/GapCard';
import { splitRule } from '@/app/market/[id]/sections/SettlementSection';
import { leanLine } from '@/components/signals/AgentForecasts';
import { arcTxUrl, shortHash } from '@/components/ui/TxToast';
import NumberRoll from '@/components/ui/NumberRoll';
import Switch from '@/components/ui/Switch';

const HASH = `0x${'ab'.repeat(32)}`;

describe('gapSentence', () => {
  it('names the gap and the side the AI favours', () => {
    expect(gapSentence(0.87, 0.5, 'price')).toEqual({
      lead: '37 pts apart.',
      rest: ' The AI is more confident in YES than the market. A gap is a reason to look closer, not proof the market is wrong.',
    });
    expect(gapSentence(0.2, 0.6, 'pool')?.rest).toContain('more confident in NO than the pool');
  });
  it('says level when they agree and null when a side is missing or invalid', () => {
    expect(gapSentence(0.5, 0.5, 'price')?.lead).toBe('Level.');
    expect(gapSentence(null, 0.5, 'price')).toBeNull();
    expect(gapSentence(Number.NaN, 0.5, 'price')).toBeNull();
    expect(gapSentence(0.5, 1.4, 'price')).toBeNull();
  });
});

describe('GapCard', () => {
  it('shows dashes, never NaN or a fake 0%, when values are missing', () => {
    const html = renderToStaticMarkup(<GapCard price={null} priceKind="price" ai={null} xLean={null} showX />);
    expect(html).toContain('—');
    expect(html).not.toContain('NaN');
    // The only 0% is the scale axis label.
    expect(html.match(/>0%</g)).toHaveLength(1);
    expect(html).toContain('No Probex forecast for this market yet.');
    expect(html).toContain('No X reading for this market yet.');
  });
  it('prints every number as text and puts AI in gold and X in info blue', () => {
    const html = renderToStaticMarkup(<GapCard price={0.5} priceKind="price" ai={0.87} xLean={0.6} showX />);
    expect(html).toContain('50%');
    expect(html).toContain('87%');
    expect(html).toContain('60%');
    expect(html).toContain('data-marker="ai"');
    expect(html).toMatch(/bg-ai[^"]*"[^>]*left:87%/);
    expect(html).toMatch(/bg-info[^"]*"[^>]*left:60%/);
  });
  it('drops the X column on non-X markets', () => {
    const html = renderToStaticMarkup(<GapCard price={0.5} priceKind="pool" ai={0.4} xLean={null} showX={false} />);
    expect(html).not.toContain('X leans');
    expect(html).toContain('Pool says');
  });
});

describe('splitRule', () => {
  it('splits a YES if / NO if rule into its halves', () => {
    expect(splitRule('YES if the BEA reports core PCE above 0.2%. NO if it is 0.2% or lower.')).toEqual({
      yes: 'if the BEA reports core PCE above 0.2%',
      no: 'if it is 0.2% or lower',
    });
  });
  it('returns null for other wording', () => {
    expect(splitRule('Resolves from the BEA release.')).toBeNull();
    expect(splitRule(null)).toBeNull();
  });
});

describe('leanLine', () => {
  it('counts the agents on the median side', () => {
    expect(leanLine([{ probability: 0.9 }, { probability: 0.7 }, { probability: 0.88 }, { probability: 0.85 }])).toBe('4 of 4 agents lean YES');
    expect(leanLine([{ probability: 0.2 }, { probability: 0.6 }, { probability: 0.3 }])).toBe('2 of 3 agents lean NO');
    expect(leanLine([{ probability: 0.4 }, { probability: 0.6 }])).toBe('2 agents, split at 50%');
    expect(leanLine([])).toBeNull();
  });
});

describe('transaction toast helpers', () => {
  it('links only a full transaction hash to the Arc explorer', () => {
    expect(arcTxUrl(HASH)).toMatch(new RegExp(`/tx/${HASH}$`));
    expect(arcTxUrl('0x1234')).toBeNull();
    expect(arcTxUrl(null)).toBeNull();
    expect(shortHash(HASH)).toBe('0xabab…abab');
  });
});

describe('NumberRoll and Switch', () => {
  it('server-renders the final value, or the fallback for a missing one', () => {
    expect(renderToStaticMarkup(<NumberRoll value={87} format={(n) => `${Math.round(n)}%`} />)).toContain('87%');
    const missing = renderToStaticMarkup(<NumberRoll value={Number.NaN} format={(n) => `${n}%`} />);
    expect(missing).toContain('—');
    expect(missing).not.toContain('NaN');
  });
  it('renders an accessible switch', () => {
    const html = renderToStaticMarkup(<Switch checked label="Show every full record" onChange={() => {}} />);
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('Show every full record');
  });
});
