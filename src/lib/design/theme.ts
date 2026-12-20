export type ThemePref = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'probex-theme';
export const THEME_EVENT = 'probex-theme-change';

export function parseThemePref(value: unknown): ThemePref | null {
  return value === 'light' || value === 'dark' || value === 'system' ? value : null;
}

/** No stored preference means dark: Probex sessions are long and the app is designed dark-first. */
export function resolveTheme(pref: ThemePref | null, prefersDark: boolean): ResolvedTheme {
  if (pref === 'light' || pref === 'dark') return pref;
  if (pref === 'system') return prefersDark ? 'dark' : 'light';
  return 'dark';
}

/** Runs in <head> before paint so a stored light preference never flashes dark. Kept dependency-free. */
export const THEME_INIT_SCRIPT = `var home = typeof location !== 'undefined' && location.pathname === '/';
try {
  var rail = localStorage.getItem('probex-rail');
  if (rail === 'open' || rail === 'closed') document.documentElement.setAttribute('data-rail', rail);
} catch (e) {}
try {
  var p = localStorage.getItem('${THEME_STORAGE_KEY}');
  var dark = p === 'light' ? false : p === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : p === 'dark' || !home;
  document.documentElement.classList.toggle('dark', dark);
} catch (e) {
  document.documentElement.classList.toggle('dark', !home);
}`;
