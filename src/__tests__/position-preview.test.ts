import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { positionCopy, PositionPreview } from '@/components/markets/PositionPreview';

describe('positionCopy: V2 / external position modal text is YES/NO, never FOLLOW/FADE', () => {
  it('names the token, with the AI hint only when there is a real AI pick', () => {
    expect(positionCopy({ token: 'NO', aiPick: 'NO' })).toEqual({
      label: 'NO position (follows the AI)',
      toast: 'NO position (follows the AI) placed on Arc.',
      submit: 'Place NO position',
      ifRight: 'If NO wins',
      ifWrong: 'If YES wins',
    });
    expect(positionCopy({ token: 'YES', aiPick: null }).toast).toBe('YES position placed on Arc.');
  });
});

describe('PositionPreview', () => {
  it('renders the win/lose cards by token', () => {
    const out = renderToStaticMarkup(createElement(PositionPreview, {
      token: 'YES', ifRight: '15.00 USDC', profitIfRight: '5.00 USDC', ifWrong: '10.00 USDC',
    })).replace(/<!-- -->/g, '');
    expect(out).toContain('If YES wins');
    expect(out).toContain('You get ≈ 15.00 USDC');
    expect(out).toContain('If NO wins');
    expect(out).toContain('You lose 10.00 USDC');
    expect(out).not.toMatch(/FOLLOW|FADE/);
  });
});
