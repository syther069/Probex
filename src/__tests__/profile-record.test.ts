import { describe, expect, it } from 'vitest';
import { heldPositions, summarize } from '@/lib/profile-record';

const side = (valueRaw: string | null) => ({ tokensRaw: '1000000', valueRaw, costRaw: null, pnlRaw: null });
const held = { stage: 'trading', claim: null, yes: side('4000000'), no: null };
const lost = { stage: 'resolved', claim: null, yes: side('0'), no: null };
const won = { stage: 'resolved', claim: { payoutRaw: '2500000' }, yes: null, no: side('2500000') };
const h = (status: string, pnlRaw: string | null) => ({ status, pnlRaw });

describe('summarize', () => {
  it('adds up what is held, the profit and the results', () => {
    expect(summarize([held, won] as never, [h('open', '-500000'), h('claimed', '3000000'), h('won', '1000000'), h('lost', '-2000000'), h('sold', null)] as never)).toEqual({
      value: 6.5, pnl: 1.5, markets: 5, won: 2, decided: 3, unknown: true,
    });
  });
  it('has no number it cannot know', () => {
    expect(summarize([], [])).toEqual({ value: 0, pnl: null, markets: 0, won: 0, decided: 0, unknown: false });
    expect(summarize(undefined, undefined)).toMatchObject({ value: null, pnl: null, markets: null });
    expect(summarize([{ ...held, yes: side(null) }] as never, undefined).value).toBeNull();
  });
});

describe('heldPositions', () => {
  it('leaves out lost shares, which stay in the wallet for ever and pay nothing', () => {
    expect(heldPositions([held, lost, won] as never)).toEqual([held, won]);
  });
});
