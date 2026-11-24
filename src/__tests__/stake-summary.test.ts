import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StakeSummary } from '@/components/markets/StakeSummary';

const render = (props: Parameters<typeof StakeSummary>[0]) =>
  renderToStaticMarkup(createElement(StakeSummary, props)).replace(/<!-- -->/g, '');

describe('StakeSummary (V1 stake modal): real pool split and AI forecast, labeled separately', () => {
  // AI picks NO and forecasts 30% YES; 30 USDC in the follow pool (backs NO), 70 USDC in the fade pool (backs YES).
  const aiNo = { prediction: 'NO', forecastYesPercent: 30, followPoolRaw: 30_000_000n, fadePoolRaw: 70_000_000n };

  it('shows the pool split from the pools, mapped to YES/NO, never from the AI probability', () => {
    const out = render(aiNo);
    expect(out).toContain('Pool share');
    expect(out).toContain('YES side 70% · NO side 30%');
  });

  it('shows the AI pick and forecast on their own line', () => {
    const out = render(aiNo);
    expect(out).toContain('AI: NO');
    expect(out).toContain('AI forecast 30% YES');
  });

  it('says so when no one has staked yet, instead of inventing a split', () => {
    const out = render({ ...aiNo, followPoolRaw: 0n, fadePoolRaw: 0n });
    expect(out).toContain('No stakes yet');
    expect(out).not.toMatch(/\d+% · NO side/);
  });

  it('omits the forecast when there is none, but still shows the pool split', () => {
    const out = render({ ...aiNo, forecastYesPercent: null });
    expect(out).not.toContain('AI forecast');
    expect(out).toContain('YES side 70%');
  });

  it('hides the AI line when the caller says there is no real forecast (aiPick null), keeping the pool split', () => {
    const out = render({ ...aiNo, aiPick: null });
    expect(out).not.toContain('AI:');
    expect(out).not.toContain('AI forecast');
    expect(out).toContain('YES side 70%');
  });
});
