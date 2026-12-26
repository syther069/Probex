import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { detailPriceModel, PayoutCards, PriceBar } from '@/components/markets/DetailTradeSummary';

const clean = (s: string) => s.replace(/<!-- -->/g, '');
type ModelInput = Parameters<typeof detailPriceModel>[0];
const renderBoth = (input: ModelInput) => {
  const model = detailPriceModel(input);
  return clean(renderToStaticMarkup(createElement('div', null,
    createElement(PriceBar, { model }), model.kind === 'v1-pool' ? createElement(PayoutCards, { model }) : null)));
};

describe('detailPriceModel + PriceBar/PayoutCards (market detail trade box)', () => {
  // V1, AI picks NO: 30 USDC follow (backs NO), 70 USDC fade (backs YES).
  const v1AiNo: ModelInput = { isV2: false, prediction: 'NO', followPoolRaw: 30_000_000n, fadePoolRaw: 70_000_000n, v2YesProbability: null };
  // V2, AI picks NO; the AMM prices YES at 62¢.
  const v2AiNo: ModelInput = { isV2: true, prediction: 'NO', followPoolRaw: 0n, fadePoolRaw: 0n, v2YesProbability: 0.62 };

  it('maps the follow side to the AI pick token', () => {
    expect(detailPriceModel(v1AiNo)).toMatchObject({ followToken: 'NO', fadeToken: 'YES' });
    expect(detailPriceModel({ ...v1AiNo, prediction: 'YES' })).toMatchObject({ followToken: 'YES', fadeToken: 'NO' });
  });

  it('V1: shows pool share mapped to YES/NO sides, with pool-estimate payouts per token', () => {
    const out = renderBoth(v1AiNo);
    expect(out).toContain('Pool share');
    expect(out).toContain('YES side 70% · NO side 30%');
    expect(out).toMatch(/YES[\s\S]{0,300}1\.43x/);
    expect(out).toMatch(/NO[\s\S]{0,300}3\.33x/);
    expect(out).toContain('Pool estimate');
    expect(out).not.toMatch(/FOLLOW|FADE/);
  });

  it('V1 with no stakes: says so, never a fake 50% or 2.00x', () => {
    const out = renderBoth({ ...v1AiNo, followPoolRaw: 0n, fadePoolRaw: 0n });
    expect(out).toContain('No stakes yet');
    expect(out).not.toContain('50%');
    expect(out).not.toContain('2.00x');
  });

  it('V2 with an empty pool: says there is no price, never a loading state or a fake 50%', () => {
    const out = renderBoth({ ...v2AiNo, v2YesProbability: null, v2Unfunded: true });
    expect(out).toContain('No price yet');
    expect(out).not.toMatch(/Loading|50%|50¢|No stakes/);
    expect(renderBoth({ ...v2AiNo, v2YesProbability: null })).toContain('Loading price');
  });

  it('V2: shows the market price from reserves, and no payout it cannot know', () => {
    const out = renderBoth(v2AiNo);
    expect(out).toContain('Market price');
    expect(out).toContain('YES 62¢ · NO 38¢');
    expect(out).not.toMatch(/\d\.\d\dx/);
    expect(out).not.toContain('Pool estimate');
    expect(out).not.toMatch(/FOLLOW|FADE/);
  });

  it('V2 before the reserves load: a loading state, never a fake 50% or 2.00x', () => {
    const out = renderBoth({ ...v2AiNo, v2YesProbability: null });
    expect(out).toContain('Loading price');
    expect(out).not.toContain('50%');
    expect(out).not.toContain('2.00x');
  });

  it('exposes the per-token price for V2 buttons, nothing for V1', () => {
    const v2 = detailPriceModel(v2AiNo);
    expect(v2.tokenPrice('YES')).toBe('62¢');
    expect(v2.tokenPrice('NO')).toBe('38¢');
    expect(detailPriceModel(v1AiNo).tokenPrice('YES')).toBeNull();
  });

  it('gives the market YES probability (0–1) from price or pool share, never the AI probability', () => {
    expect(detailPriceModel(v2AiNo).yesShare).toBeCloseTo(0.62);
    expect(detailPriceModel(v1AiNo).yesShare).toBeCloseTo(0.7);
    expect(detailPriceModel({ ...v2AiNo, v2YesProbability: null }).yesShare).toBeNull();
  });
});
