import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import Identicon, { identiconCells } from '@/components/ui/Identicon';
import { StatCard } from '@/components/ui/StatCard';

describe('Identicon', () => {
  const a = '0x1234567890abcdef1234567890abcdef12345678';
  it('draws the same mark for the same address, any case', () => {
    expect(identiconCells(a)).toEqual(identiconCells(a.toUpperCase().replace('0X', '0x')));
  });
  it('is mirrored left to right', () => {
    const cells = identiconCells(a);
    for (let row = 0; row < 5; row++) {
      expect(cells[row * 5]).toBe(cells[row * 5 + 4]);
      expect(cells[row * 5 + 1]).toBe(cells[row * 5 + 3]);
    }
  });
  it('differs between addresses and is hidden from screen readers', () => {
    expect(identiconCells(a)).not.toEqual(identiconCells('0xffffffffffffffffffffffffffffffffffffffff'));
    expect(renderToStaticMarkup(<Identicon address={a} />)).toContain('aria-hidden');
  });
});

describe('StatCard', () => {
  it('shows the label, value and an accessible hint', () => {
    const html = renderToStaticMarkup(<StatCard label="Cash" value="$1.00 test USDC" hint="USDC not in a position." />);
    expect(html).toContain('Cash');
    expect(html).toContain('$1.00 test USDC');
    expect(html).toContain('role="tooltip"');
    expect(html).toContain('About Cash');
  });
  it('colours losses with the danger role', () => {
    expect(renderToStaticMarkup(<StatCard label="P&L" value="-$2.00" tone="danger" />)).toContain('text-danger');
  });
});

describe('Tooltip layout', () => {
  it('takes no layout space until shown, so it cannot widen a phone page', () => {
    const html = renderToStaticMarkup(<StatCard label="Cash" value="1" hint="Long explanation" />);
    expect(html).toMatch(/role="tooltip"[^>]*class="([^"]*\s)?hidden(\s|")/);
    // The visible bubble is not on the page at all while it is closed.
    expect(html).not.toContain('w-max');
  });
});
