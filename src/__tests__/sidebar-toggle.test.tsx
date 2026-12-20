import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppSidebar, railOpen, railAttrFromStorage } from '@/components/layout/AppSidebar';
import { THEME_INIT_SCRIPT } from '@/lib/design/theme';

describe('Probex logo goes to the landing page', () => {
  it('links the sidebar logo and name to /', () => {
    const html = renderToStaticMarkup(<AppSidebar pathname="/markets" />);
    const brand = html.match(/<a[^>]*aria-label="Probex home"[^>]*>/)?.[0] ?? '';
    expect(brand).toContain('href="/"');
    expect(html).not.toContain('Probex, to the markets');
  });
});

describe('sidebar open and closed', () => {
  it('follows the screen width until the person chooses', () => {
    expect(railOpen(null, true)).toBe(true);
    expect(railOpen(null, false)).toBe(false);
  });

  it('keeps an explicit choice at every desktop width', () => {
    expect(railOpen('open', false)).toBe(true);
    expect(railOpen('closed', true)).toBe(false);
  });

  it('reads only known stored values', () => {
    expect(railAttrFromStorage('open')).toBe('open');
    expect(railAttrFromStorage('closed')).toBe('closed');
    expect(railAttrFromStorage('weird')).toBeNull();
    expect(railAttrFromStorage(null)).toBeNull();
  });

  it('restores an open choice before paint, not only a closed one', () => {
    expect(THEME_INIT_SCRIPT).toContain("'open'");
    expect(THEME_INIT_SCRIPT).toContain("'closed'");
  });
});
