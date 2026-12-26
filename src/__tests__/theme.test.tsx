import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolveTheme, THEME_INIT_SCRIPT, THEME_STORAGE_KEY, parseThemePref } from '@/lib/design/theme';
import Logo from '@/components/ui/Logo';

function runInitScript(stored: string | null, prefersDark: boolean, pathname = '/markets') {
  const classes = new Set<string>();
  const documentElement = {
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)),
    },
    style: {} as Record<string, string>,
  };
  const localStorage = { getItem: (key: string) => (key === THEME_STORAGE_KEY ? stored : null) };
  const matchMedia = () => ({ matches: prefersDark });
  new Function('document', 'localStorage', 'matchMedia', 'location', THEME_INIT_SCRIPT)({ documentElement }, localStorage, matchMedia, { pathname });
  return classes;
}

describe('theme preference', () => {
  it('starts the landing page like every other page and respects explicit choices', () => {
    expect(runInitScript(null, false, '/').has('dark')).toBe(true);
    expect(runInitScript('light', true, '/').has('dark')).toBe(false);
    expect(runInitScript('dark', false, '/').has('dark')).toBe(true);
    expect(runInitScript('system', true, '/').has('dark')).toBe(true);
  });
  it('defaults to dark with no stored preference', () => {
    expect(resolveTheme(null, false)).toBe('dark');
  });

  it('honors an explicit light or dark preference over the OS', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('follows the OS for system', () => {
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('system', true)).toBe('dark');
  });

  it('ignores unknown stored values', () => {
    expect(parseThemePref('purple')).toBeNull();
    expect(parseThemePref('system')).toBe('system');
  });

  it('init script renders a stored light preference without the dark class', () => {
    expect(runInitScript('light', true).has('dark')).toBe(false);
  });

  it('init script applies dark by default and for system on a dark OS', () => {
    expect(runInitScript(null, false).has('dark')).toBe(true);
    expect(runInitScript('system', true).has('dark')).toBe(true);
    expect(runInitScript('system', false).has('dark')).toBe(false);
  });
});

describe('Logo', () => {
  it('is the split X mark, filled only through the mark role so it follows the theme', () => {
    const html = renderToStaticMarkup(<Logo />);
    expect(html).toContain('<svg');
    expect(html.match(/<path/g)).toHaveLength(2);
    expect(html).toContain('fill-mark');
    expect(html).not.toContain('stroke-');
    expect(html).not.toMatch(/#[0-9a-fA-F]{6}/);
    expect(html).toContain('Probex');
  });
});
